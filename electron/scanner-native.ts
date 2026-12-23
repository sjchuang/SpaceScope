// Reads the result of the native Windows scanner (native/scan-helper.cs) and turns it into the
// same tree the JavaScript scanner produces. The record format is described in that file.
import { spawn } from 'child_process'
import path from 'path'
import {
    AGGREGATE_SUFFIX, ScanCancelledError, scanDirectory,
    type DirectoryNode, type FileNode, type ScanOptions, type ScanProgress, type ScanResult, type ScanStats,
} from './scanner'

/** The helper could not be used at all (missing, blocked, crashed): the caller falls back to JavaScript */
export class HelperUnavailableError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'HelperUnavailableError'
    }
}

const NO_PARENT = 0xFFFFFFFF
const bySizeThenName = (a: { size: number, name: string }, b: { size: number, name: string }) =>
    b.size - a.size || a.name.localeCompare(b.name)

export function scanWithHelper(helperPath: string, folder: string, options: ScanOptions = {}): Promise<ScanResult> {
    const rootPath = path.resolve(folder)
    const { onProgress, progressIntervalMs = 100, signal, maxFilesPerDirectory = 500 } = options

    return new Promise<ScanResult>((resolve, reject) => {
        const startedAt = Date.now()
        const progress: ScanProgress = { files: 0, dirs: 0, bytes: 0, skipped: 0, currentPath: rootPath }
        let lastReport = 0

        // Folder ids are handed out in the order folders are found, so a folder always has a
        // lower id than everything inside it.
        const folders: DirectoryNode[] = []
        const parents: number[] = []
        const unreadable = new Set<number>()
        const separator = '\\'
        const childPath = (parent: DirectoryNode, name: string) =>
            parent.path.endsWith(separator) ? parent.path + name : parent.path + separator + name

        let pending: Buffer = Buffer.alloc(0)
        let finished = false
        let settled = false
        let malformed = false

        const child = spawn(helperPath, [rootPath, String(maxFilesPerDirectory)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })

        const settle = (action: () => void) => {
            if (settled) return
            settled = true
            clearInterval(cancelWatch)
            action()
        }
        const cancelWatch = setInterval(() => {
            if (signal?.cancelled) {
                child.kill()
                settle(() => reject(new ScanCancelledError()))
            }
        }, 50)

        /** Parses as many whole records as `pending` holds */
        const parse = () => {
            const data = pending
            let at = 0
            for (;;) {
                if (at >= data.length) break
                const kind = data[at]
                if (kind === 0x44 /* D */) {
                    if (at + 27 > data.length) break
                    const nameLength = data.readUInt16LE(at + 25)
                    if (at + 27 + nameLength > data.length) break
                    const id = data.readUInt32LE(at + 1)
                    const parentId = data.readUInt32LE(at + 5)
                    const name = data.toString('utf8', at + 27, at + 27 + nameLength)
                    const parent = parentId === NO_PARENT ? null : folders[parentId]
                    const folderPath = parent ? childPath(parent, name) : rootPath
                    folders[id] = {
                        // path.basename() is empty for a drive root such as "C:\"
                        name: parent ? name : (path.basename(rootPath) || rootPath),
                        path: folderPath,
                        type: 'directory',
                        size: 0,
                        children: [],
                        createdAt: data.readDoubleLE(at + 9),
                        modifiedAt: data.readDoubleLE(at + 17),
                        fileCount: 0,
                    }
                    parents[id] = parentId
                    progress.dirs++
                    progress.currentPath = folderPath
                    at += 27 + nameLength
                } else if (kind === 0x46 /* F */) {
                    if (at + 31 > data.length) break
                    const nameLength = data.readUInt16LE(at + 29)
                    if (at + 31 + nameLength > data.length) break
                    const parent = folders[data.readUInt32LE(at + 1)]
                    const size = data.readDoubleLE(at + 5)
                    const name = data.toString('utf8', at + 31, at + 31 + nameLength)
                    const file: FileNode = {
                        name,
                        path: childPath(parent, name),
                        size,
                        type: 'file',
                        createdAt: data.readDoubleLE(at + 13),
                        modifiedAt: data.readDoubleLE(at + 21),
                    }
                    parent.children.push(file)
                    parent.fileCount++
                    progress.files++
                    progress.bytes += size
                    at += 31 + nameLength
                } else if (kind === 0x41 /* A */) {
                    if (at + 17 > data.length) break
                    const parent = folders[data.readUInt32LE(at + 1)]
                    const count = data.readUInt32LE(at + 5)
                    const size = data.readDoubleLE(at + 9)
                    parent.children.push({
                        name: `${count} smaller files`,
                        path: childPath(parent, AGGREGATE_SUFFIX),
                        size,
                        type: 'file',
                        createdAt: 0,
                        modifiedAt: 0,
                        aggregate: count,
                    })
                    parent.fileCount += count
                    progress.files += count
                    progress.bytes += size
                    at += 17
                } else if (kind === 0x58 /* X */) {
                    if (at + 5 > data.length) break
                    unreadable.add(data.readUInt32LE(at + 1))
                    progress.dirs--
                    progress.skipped++
                    at += 5
                } else if (kind === 0x45 /* E */) {
                    finished = true
                    at += 1
                } else {
                    malformed = true
                    return
                }
            }
            pending = at === data.length ? Buffer.alloc(0) : data.subarray(at)
        }

        child.stdout.on('data', (chunk: Buffer) => {
            if (settled || malformed) return
            pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
            try {
                parse()
            } catch {
                malformed = true
            }
            if (malformed) {
                child.kill()
                return
            }
            if (onProgress) {
                const now = Date.now()
                if (now - lastReport >= progressIntervalMs) {
                    lastReport = now
                    onProgress({ ...progress })
                }
            }
        })

        child.on('error', (error) => settle(() => reject(new HelperUnavailableError(error.message))))

        child.on('close', (code) => {
            if (signal?.cancelled) return settle(() => reject(new ScanCancelledError()))
            if (code === 2) {
                const error = new Error(`ENOENT: cannot read folder '${rootPath}'`) as NodeJS.ErrnoException
                error.code = 'ENOENT'
                return settle(() => reject(error))
            }
            if (code !== 0 || malformed || !finished || !folders[0]) {
                return settle(() => reject(new HelperUnavailableError(`scan helper stopped early (exit code ${code})`)))
            }

            // Children before parents: sizes and counts add up towards the root
            for (let id = folders.length - 1; id >= 0; id--) {
                const folder = folders[id]
                if (!folder) continue
                const files: FileNode[] = []
                const directories: DirectoryNode[] = []
                let merged: FileNode | null = null
                let size = 0
                for (const entry of folder.children) {
                    size += entry.size
                    if (entry.type === 'directory') directories.push(entry)
                    else if (entry.aggregate) merged = entry
                    else files.push(entry)
                }
                files.sort(bySizeThenName)
                directories.sort(bySizeThenName)
                if (merged) files.push(merged)
                folder.children = [...directories, ...files].sort((a, b) => b.size - a.size)
                folder.size = size
                const parentId = parents[id]
                if (parentId !== NO_PARENT) {
                    const parent = folders[parentId]
                    parent.children.push(folder)
                    parent.fileCount += folder.fileCount
                }
            }

            const root = folders[0]
            const stats: ScanStats = { ...progress, currentPath: root.path, durationMs: Date.now() - startedAt }
            onProgress?.({ ...progress, currentPath: root.path })
            settle(() => resolve({ root, stats }))
        })
    })
}

/**
 * Measure a folder with the fastest scanner there is for this system: the native helper on
 * Windows when it is there, and the JavaScript scanner everywhere else or if the helper fails.
 */
export async function scanFolder(rootPath: string, options: ScanOptions & { helperPath?: string | null } = {}): Promise<ScanResult> {
    const { helperPath, ...scanOptions } = options
    if (helperPath && process.platform === 'win32') {
        try {
            return await scanWithHelper(helperPath, rootPath, scanOptions)
        } catch (error) {
            if (!(error instanceof HelperUnavailableError)) throw error
        }
    }
    return scanDirectory(rootPath, scanOptions)
}

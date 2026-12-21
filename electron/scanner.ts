import fs from 'fs/promises'
import path from 'path'

export interface FileNode {
    name: string
    size: number
    path: string
    type: 'file'
    createdAt: number
    modifiedAt: number
    /** Set on the placeholder that stands for many small files of one folder: how many files it replaces */
    aggregate?: number
}

export interface DirectoryNode {
    name: string
    size: number
    path: string
    type: 'directory'
    children: (FileNode | DirectoryNode)[]
    createdAt: number
    modifiedAt: number
    /** Number of files below this folder, at any depth */
    fileCount: number
}

export type ScanNode = FileNode | DirectoryNode

export interface ScanProgress {
    files: number
    dirs: number
    bytes: number
    /** Folders and files that could not be read (no permission, locked, vanished) */
    skipped: number
    currentPath: string
}

export interface ScanStats extends ScanProgress {
    durationMs: number
}

export interface ScanOptions {
    /** Called at most every `progressIntervalMs` while scanning */
    onProgress?: (progress: ScanProgress) => void
    progressIntervalMs?: number
    /** Set `cancelled` to true to stop the scan; scanDirectory then rejects with ScanCancelledError */
    signal?: { cancelled: boolean }
    /** Files kept individually per folder; the rest are merged into one placeholder node */
    maxFilesPerDirectory?: number
    /** File system operations running at the same time */
    concurrency?: number
}

export interface ScanResult {
    root: DirectoryNode
    stats: ScanStats
}

export class ScanCancelledError extends Error {
    constructor() {
        super('Scan cancelled')
        this.name = 'ScanCancelledError'
    }
}

/** Suffix of the path given to the placeholder node, so it can never collide with a real file */
export const AGGREGATE_SUFFIX = '*'

/** Lets at most `limit` tasks run at once; the rest wait in line */
function createLimiter(limit: number) {
    let active = 0
    const waiting: (() => void)[] = []
    return async function run<T>(task: () => Promise<T>): Promise<T> {
        if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve))
        active++
        try {
            return await task()
        } finally {
            active--
            waiting.shift()?.()
        }
    }
}

/**
 * Measure a folder and everything below it.
 *
 * - Hidden files and folders are included: they take up space like any other.
 * - Symbolic links and junctions are not followed, so nothing is counted twice and loops are impossible.
 * - Entries that cannot be read are skipped and counted in `stats.skipped`.
 */
export async function scanDirectory(rootPath: string, options: ScanOptions = {}): Promise<ScanResult> {
    const {
        onProgress,
        progressIntervalMs = 100,
        signal,
        maxFilesPerDirectory = 500,
        concurrency = 48,
    } = options

    const startedAt = Date.now()
    const limit = createLimiter(concurrency)
    const progress: ScanProgress = { files: 0, dirs: 0, bytes: 0, skipped: 0, currentPath: rootPath }
    let lastReport = 0

    const report = (currentPath: string) => {
        if (!onProgress) return
        const now = Date.now()
        if (now - lastReport < progressIntervalMs) return
        lastReport = now
        progress.currentPath = currentPath
        onProgress({ ...progress })
    }

    const checkCancelled = () => {
        if (signal?.cancelled) throw new ScanCancelledError()
    }

    const scan = async (dirPath: string, isRoot: boolean): Promise<DirectoryNode> => {
        checkCancelled()

        // path.basename() is empty for a drive root such as "C:\" on Windows (or "/")
        const node: DirectoryNode = {
            name: path.basename(dirPath) || dirPath,
            path: dirPath,
            type: 'directory',
            size: 0,
            children: [],
            createdAt: 0,
            modifiedAt: 0,
            fileCount: 0,
        }

        let entries: import('fs').Dirent[]
        try {
            const [stats, list] = await limit(() => Promise.all([
                fs.lstat(dirPath),
                fs.readdir(dirPath, { withFileTypes: true }),
            ]))
            node.createdAt = stats.birthtimeMs
            node.modifiedAt = stats.mtimeMs
            entries = list
        } catch (err) {
            // The folder the user asked for must be readable; anything below it is skipped quietly
            if (isRoot) throw err
            progress.skipped++
            return node
        }

        progress.dirs++
        report(dirPath)

        const files: FileNode[] = []
        const directories: DirectoryNode[] = []

        await Promise.all(entries.map(async (entry) => {
            const fullPath = path.join(dirPath, entry.name)
            if (entry.isDirectory()) {
                directories.push(await scan(fullPath, false))
            } else if (entry.isFile()) {
                checkCancelled()
                try {
                    const stats = await limit(() => fs.lstat(fullPath))
                    files.push({
                        name: entry.name,
                        path: fullPath,
                        size: stats.size,
                        type: 'file',
                        createdAt: stats.birthtimeMs,
                        modifiedAt: stats.mtimeMs,
                    })
                    progress.files++
                    progress.bytes += stats.size
                } catch {
                    progress.skipped++
                }
            }
            // Symbolic links, junctions, sockets and devices are deliberately left out
        }))

        checkCancelled()

        files.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))
        directories.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))

        let kept = files
        if (files.length > maxFilesPerDirectory) {
            kept = files.slice(0, maxFilesPerDirectory)
            const rest = files.slice(maxFilesPerDirectory)
            kept.push({
                name: `${rest.length} smaller files`,
                path: path.join(dirPath, AGGREGATE_SUFFIX),
                size: rest.reduce((sum, f) => sum + f.size, 0),
                type: 'file',
                createdAt: 0,
                modifiedAt: 0,
                aggregate: rest.length,
            })
        }

        node.children = [...directories, ...kept].sort((a, b) => b.size - a.size)
        node.fileCount = files.length + directories.reduce((sum, d) => sum + d.fileCount, 0)
        node.size = files.reduce((sum, f) => sum + f.size, 0) + directories.reduce((sum, d) => sum + d.size, 0)
        return node
    }

    const root = await scan(path.resolve(rootPath), true)
    const stats: ScanStats = { ...progress, currentPath: root.path, durationMs: Date.now() - startedAt }
    onProgress?.({ ...progress, currentPath: root.path })
    return { root, stats }
}

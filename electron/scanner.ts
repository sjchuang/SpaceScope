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
    /** Folders taken from the previous scan because nothing was added to or removed from them since */
    reusedDirs?: number
}

/** What an earlier scan of the same folder found, used to skip folders that have not changed */
export interface PreviousScan {
    root: DirectoryNode
    /** When that scan read the disk */
    scannedAt: number
}

/**
 * A folder's own modification time changes when something is added to it, removed from it or
 * renamed in it. A folder whose time is what it was at the last scan therefore still holds the
 * same entries, and what was found then can be used again without reading it.
 *
 * Measured on half a million files this takes a scan from 43 s to under 3 s here, where every
 * file otherwise has to be asked for its size. The native Windows scanner gains nothing from it
 * (listing a folder there already returns every size), so it is not used on Windows.
 *
 * What this cannot see is a file that was rewritten in place: its size may have changed while
 * its folder's time did not. That is the price of the speed, and why a full scan stays on offer.
 *
 * A folder changed within moments of the last scan is never trusted: the change and the scan
 * may carry the same time.
 */
const RACY_MS = 2000
export function isReusable(previous: DirectoryNode | undefined, modifiedAt: number, scannedAt: number): previous is DirectoryNode {
    return !!previous && previous.children.length > 0 && modifiedAt > 0
        && previous.modifiedAt === modifiedAt && modifiedAt < scannedAt - RACY_MS
}

/**
 * File systems where a folder's time is known to change with its entries. On others (FAT and exFAT
 * sticks, most network shares) it may not, so nothing is reused there. Values are statfs types.
 */
const TRUSTED_FILE_SYSTEMS = new Set([
    0xEF53,      // ext2, ext3, ext4
    0x9123683E,  // btrfs
    0x58465342,  // xfs
    0x2FC12FC1,  // zfs
    0xF2F52010,  // f2fs
    0x01021994,  // tmpfs
    0x794C7630,  // overlayfs
    0x1A,        // apfs (macOS)
    0x11,        // hfs+ (macOS)
])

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
    /** An earlier scan of the same folder: folders unchanged since then are not read again */
    previous?: PreviousScan | null
    /** For tests: reuse whatever the file system is */
    trustFileSystem?: boolean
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
        previous = null,
    } = options

    const startedAt = Date.now()
    const limit = createLimiter(concurrency)
    const progress: ScanProgress = { files: 0, dirs: 0, bytes: 0, skipped: 0, currentPath: rootPath }
    let lastReport = 0
    let reusedDirs = 0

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

    // Reuse only on a file system known to keep folder times, and only on the same volume as the
    // folder that was asked for: something mounted further down may be of another kind
    let rootDevice: number | null = null
    if (previous && path.resolve(rootPath) === previous.root.path) {
        try {
            const trusted = options.trustFileSystem || (process.platform !== 'win32'
                && TRUSTED_FILE_SYSTEMS.has(Number((await fs.statfs(rootPath)).type) >>> 0))
            if (trusted) rootDevice = (await fs.lstat(rootPath)).dev
        } catch {
            rootDevice = null
        }
    }

    const scan = async (dirPath: string, isRoot: boolean, before?: DirectoryNode): Promise<DirectoryNode> => {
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
        let reuse = false
        try {
            const stats = await limit(() => fs.lstat(dirPath))
            node.createdAt = stats.birthtimeMs
            node.modifiedAt = stats.mtimeMs
            const sameVolume = rootDevice !== null && stats.dev === rootDevice
            if (!sameVolume) before = undefined

            reuse = !!previous && stats.isDirectory() && isReusable(before, stats.mtimeMs, previous.scannedAt)
            entries = reuse ? [] : await limit(() => fs.readdir(dirPath, { withFileTypes: true }))
        } catch (err) {
            // The folder the user asked for must be readable; anything below it is skipped quietly
            if (isRoot) throw err
            progress.skipped++
            return node
        }

        if (reuse && before) {
            // Same entries as last time: the files are taken as they were found then, and only
            // the folders inside are looked at, each by its own time
            progress.dirs++
            reusedDirs++
            report(dirPath)
            const keptFiles: FileNode[] = []
            const pending: Promise<DirectoryNode>[] = []
            for (const child of before.children) {
                if (child.type === 'directory') pending.push(scan(child.path, false, child))
                else keptFiles.push(child)
            }
            const subfolders = await Promise.all(pending)
            checkCancelled()
            let fileCount = 0
            let size = 0
            for (const file of keptFiles) {
                fileCount += file.aggregate || 1
                size += file.size
            }
            progress.files += fileCount
            progress.bytes += size
            node.children = [...subfolders, ...keptFiles].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))
            node.fileCount = fileCount + subfolders.reduce((sum, d) => sum + d.fileCount, 0)
            node.size = size + subfolders.reduce((sum, d) => sum + d.size, 0)
            return node
        }

        progress.dirs++
        report(dirPath)

        const files: FileNode[] = []
        const directories: DirectoryNode[] = []
        // This folder changed, but the folders inside it may not have
        let known: Map<string, DirectoryNode> | null = null
        if (before) {
            known = new Map()
            for (const child of before.children) if (child.type === 'directory') known.set(child.name, child)
        }

        await Promise.all(entries.map(async (entry) => {
            const fullPath = path.join(dirPath, entry.name)
            if (entry.isDirectory()) {
                directories.push(await scan(fullPath, false, known?.get(entry.name)))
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

    const root = await scan(path.resolve(rootPath), true, rootDevice !== null ? previous?.root : undefined)
    const stats: ScanStats = { ...progress, currentPath: root.path, durationMs: Date.now() - startedAt, reusedDirs }
    onProgress?.({ ...progress, currentPath: root.path })
    return { root, stats }
}

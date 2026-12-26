// A scan of a whole drive takes minutes, and most of what it found is still true the next day.
// Each finished scan is kept on disk, so the next scan of the same folder only has to read the
// folders that changed since (see isReusable in scanner.ts).
import { createHash } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { promisify } from 'util'
import v8 from 'v8'
import zlib from 'zlib'
import type { PackedTree } from '../src/lib/treeCodec'
import type { ScanStats } from '../src/types'

export interface SavedScan {
    tree: PackedTree
    stats: ScanStats
    /** When the disk was read */
    scannedAt: number
}

const FORMAT = 1
/** Scans of big drives are tens of megabytes each, and this is a tool for freeing space */
const MAX_SAVED_SCANS = 6
const EXTENSION = '.scan'

const gzip = promisify(zlib.gzip)
const gunzip = promisify(zlib.gunzip)

let directory = ''
// One write at a time: two saves of the same folder must not interleave
let writing: Promise<unknown> = Promise.resolve()

export function configureScanStore(userData: string): void {
    directory = path.join(userData, 'scans')
}

/** Windows paths name the same folder whatever their case */
export function sameFolder(a: string, b: string): boolean {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function fileFor(root: string): string {
    const key = process.platform === 'win32' ? root.toLowerCase() : root
    return path.join(directory, createHash('sha1').update(key).digest('hex').slice(0, 32) + EXTENSION)
}

function isPackedTree(tree: unknown): tree is PackedTree {
    const t = tree as PackedTree
    if (!t || typeof t.rootPath !== 'string' || typeof t.separator !== 'string' || typeof t.names !== 'string') return false
    if (!(t.sizes instanceof Float64Array) || !(t.created instanceof Float64Array) || !(t.modified instanceof Float64Array)) return false
    if (!(t.childCounts instanceof Uint32Array) || !(t.counts instanceof Uint32Array)) return false
    const length = t.sizes.length
    return length > 0 && t.created.length === length && t.modified.length === length
        && t.childCounts.length === length && t.counts.length === length
}

function isSavedScan(value: unknown): value is SavedScan {
    const scan = value as SavedScan
    return !!scan && isPackedTree(scan.tree) && !!scan.stats && typeof scan.stats === 'object'
        && typeof scan.scannedAt === 'number' && Number.isFinite(scan.scannedAt)
}

async function prune(): Promise<void> {
    const names = (await fs.readdir(directory)).filter(name => name.endsWith(EXTENSION))
    if (names.length <= MAX_SAVED_SCANS) return
    const files = await Promise.all(names.map(async name => {
        const file = path.join(directory, name)
        return { file, usedAt: (await fs.stat(file)).mtimeMs }
    }))
    files.sort((a, b) => b.usedAt - a.usedAt)
    await Promise.all(files.slice(MAX_SAVED_SCANS).map(({ file }) => fs.rm(file, { force: true })))
}

export function saveScan(scan: SavedScan): Promise<void> {
    const job = writing.then(async () => {
        if (!directory) return
        await fs.mkdir(directory, { recursive: true })
        const packed = await gzip(v8.serialize({ format: FORMAT, ...scan }), { level: 1 })
        const file = fileFor(scan.tree.rootPath)
        // Written beside the real file first: a crash half way leaves the previous scan intact
        await fs.writeFile(file + '.tmp', packed)
        await fs.rename(file + '.tmp', file)
        await prune()
    })
    writing = job.catch(() => { })
    return job
}

/** The saved scan of exactly this folder, or null when there is none that can be used */
export async function loadScan(root: string): Promise<SavedScan | null> {
    if (!directory) return null
    await writing
    const file = fileFor(root)
    try {
        const stored = v8.deserialize(await gunzip(await fs.readFile(file)))
        if (stored?.format !== FORMAT || !isSavedScan(stored) || !sameFolder(stored.tree.rootPath, root)) return null
        // The scans used least recently are the ones dropped
        const now = new Date()
        await fs.utimes(file, now, now).catch(() => { })
        return { tree: stored.tree, stats: stored.stats, scannedAt: stored.scannedAt }
    } catch {
        return null
    }
}

export async function forgetScan(root: string): Promise<void> {
    if (!directory) return
    await writing
    await fs.rm(fileFor(root), { force: true }).catch(() => { })
}

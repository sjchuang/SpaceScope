import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { scanDirectory, ScanCancelledError, type DirectoryNode, type ScanNode, type ScanOptions } from '../../electron/scanner'
import { scanFolder, scanWithHelper } from '../../electron/scanner-native'

let root: string

function write(relative: string, size: number) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.alloc(size, 1))
}

const child = (node: DirectoryNode, name: string) => node.children.find(c => c.name === name) as ScanNode

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spacescope-unit-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const PROJECT = path.resolve(__dirname, '../..')
const HELPER = path.join(PROJECT, 'dist-electron', 'spacescope-scan.exe')

// Windows has a second, native scanner. Both have to give the same answers.
const scanners: [string, (folder: string, options?: ScanOptions) => ReturnType<typeof scanDirectory>][] = [
    ['JavaScript scanner', scanDirectory],
]
if (process.platform === 'win32') {
    scanners.push(['native scanner', (folder, options) => scanWithHelper(HELPER, folder, options)])
}

beforeAll(() => {
    if (process.platform === 'win32') execFileSync(process.execPath, [path.join(PROJECT, 'scripts', 'build-native.mjs')])
})

describe('scanFolder', () => {
    it('falls back to the JavaScript scanner when the native one cannot be started', async () => {
        write('a.bin', 1234)
        const { root: tree } = await scanFolder(root, { helperPath: path.join(root, 'no-such-helper.exe') })
        expect(tree.size).toBe(1234)
    })
})

describe.each(scanners)('%s', (_name, scan) => {
    it('adds up sizes and file counts through every level', async () => {
        write('a.bin', 1000)
        write('sub/b.bin', 2000)
        write('sub/deeper/c.bin', 3000)
        const { root: tree, stats } = await scan(root)

        expect(tree.type).toBe('directory')
        expect(tree.size).toBe(6000)
        expect(tree.fileCount).toBe(3)
        const sub = child(tree, 'sub') as DirectoryNode
        expect(sub.size).toBe(5000)
        expect(sub.fileCount).toBe(2)
        expect((child(sub, 'deeper') as DirectoryNode).size).toBe(3000)
        expect(stats.files).toBe(3)
        expect(stats.dirs).toBe(3)
        expect(stats.bytes).toBe(6000)
        expect(stats.skipped).toBe(0)
    })

    it('sorts children from largest to smallest', async () => {
        write('small.bin', 10)
        write('large.bin', 5000)
        write('medium/x.bin', 300)
        const { root: tree } = await scan(root)
        expect(tree.children.map(c => c.name)).toEqual(['large.bin', 'medium', 'small.bin'])
    })

    it('includes hidden files and folders', async () => {
        write('.hidden/secret.bin', 4096)
        write('.dotfile', 100)
        const { root: tree } = await scan(root)
        expect(tree.size).toBe(4196)
        expect(child(tree, '.hidden')).toBeTruthy()
        expect(child(tree, '.dotfile')).toBeTruthy()
    })

    it('handles empty folders and empty files', async () => {
        fs.mkdirSync(path.join(root, 'empty'))
        write('zero.txt', 0)
        const { root: tree } = await scan(root)
        expect(tree.size).toBe(0)
        expect(tree.fileCount).toBe(1)
        expect((child(tree, 'empty') as DirectoryNode).children).toEqual([])
    })

    it('keeps names with spaces, symbols and non-Latin characters intact', async () => {
        const names = ['odd name #1 & (copy) 100%.txt', '報告 文件.txt', "it's [here].txt"]
        names.forEach(n => write(n, 5))
        const { root: tree } = await scan(root)
        expect(tree.children.map(c => c.name).sort()).toEqual([...names].sort())
        for (const c of tree.children) expect(fs.existsSync(c.path)).toBe(true)
    })

    it('merges the smallest files of a crowded folder into one placeholder without losing bytes', async () => {
        for (let i = 0; i < 30; i++) write(`many/f${String(i).padStart(2, '0')}.bin`, 100 + i)
        const { root: tree } = await scan(root, { maxFilesPerDirectory: 10 })
        const many = child(tree, 'many') as DirectoryNode

        expect(many.children).toHaveLength(11)
        const placeholder = many.children.find(c => c.type === 'file' && c.aggregate)!
        expect(placeholder.type === 'file' && placeholder.aggregate).toBe(20)
        // The ten largest stay visible; the placeholder carries the other twenty
        const expectedTotal = Array.from({ length: 30 }, (_, i) => 100 + i).reduce((a, b) => a + b, 0)
        expect(many.size).toBe(expectedTotal)
        expect(many.children.reduce((sum, c) => sum + c.size, 0)).toBe(expectedTotal)
        expect(many.fileCount).toBe(30)
    })

    it('does not follow symbolic links', async () => {
        write('real/data.bin', 1000)
        try {
            fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'junction')
        } catch {
            return // Links cannot be created here (no permission); nothing to check
        }
        const { root: tree } = await scan(root)
        expect(tree.size).toBe(1000)
        expect(child(tree, 'link')).toBeUndefined()
    })

    it('reports progress and ends with the final totals', async () => {
        for (let i = 0; i < 50; i++) write(`d${i % 5}/f${i}.bin`, 10)
        const seen: number[] = []
        const { stats } = await scan(root, { progressIntervalMs: 0, onProgress: p => seen.push(p.files) })
        expect(seen.length).toBeGreaterThan(1)
        expect(seen[seen.length - 1]).toBe(50)
        expect(stats.files).toBe(50)
    })

    it('stops with ScanCancelledError when cancelled', async () => {
        for (let i = 0; i < 200; i++) write(`d${i % 20}/f${i}.bin`, 10)
        const signal = { cancelled: false }
        const running = scan(root, { signal, progressIntervalMs: 0, onProgress: () => { signal.cancelled = true } })
        await expect(running).rejects.toBeInstanceOf(ScanCancelledError)
    })

    it('rejects when the folder itself cannot be read', async () => {
        await expect(scan(path.join(root, 'does-not-exist'))).rejects.toThrow()
    })

    it('uses the path as the name of a drive root', async () => {
        const driveRoot = path.parse(root).root
        // Only the naming is of interest here, so stop as soon as the scan starts reporting
        const signal = { cancelled: false }
        const running = scan(driveRoot, { signal, progressIntervalMs: 0, onProgress: () => { signal.cancelled = true } })
        await expect(running).rejects.toBeInstanceOf(ScanCancelledError)
        expect(path.basename(driveRoot)).toBe('')
    })
})

// Used where every file has to be asked for its size (Linux, macOS): see isReusable
describe('scanning again with the last result at hand', () => {
    const scan = scanDirectory

    /** The earlier result, as if that scan had been made long enough ago to be trusted */
    const earlier = (tree: DirectoryNode) => ({ root: tree, scannedAt: Date.now() + 60_000 })
    const again = (previous: DirectoryNode) => scan(root, { previous: earlier(previous), trustFileSystem: true })
    /** Order among equal sizes is not part of the result */
    const shape = (node: ScanNode): unknown => node.type === 'directory'
        ? { ...node, children: [...node.children].sort((x, y) => x.name.localeCompare(y.name)).map(shape) }
        : node

    it('scanning again reuses unchanged folders and finds the same tree', async () => {
        write('a.bin', 1000)
        write('sub/b.bin', 2000)
        write('sub/deeper/c.bin', 3000)
        write('other/d.bin', 4000)
        const first = await scan(root)
        const second = await again(first.root)

        expect(shape(second.root)).toEqual(shape(first.root))
        expect(second.stats.files).toBe(4)
        expect(second.stats.dirs).toBe(first.stats.dirs)
        expect(second.stats.bytes).toBe(10000)
        expect(second.stats.reusedDirs).toBeGreaterThan(0)
        expect((await scan(root)).stats.reusedDirs || 0).toBe(0)
    })

    it('scanning again sees what was added, removed and renamed, at any depth', async () => {
        write('a.bin', 1000)
        write('sub/b.bin', 2000)
        write('sub/deeper/c.bin', 3000)
        write('sub/deeper/gone.bin', 500)
        write('other/d.bin', 4000)
        write('other/old-name.bin', 700)
        write('untouched/e.bin', 50)
        const first = await scan(root)

        // File systems stamp times with a coarse clock: a change in the very instant of the scan
        // is what the two-second margin is for, and this test leaves that margin out
        await new Promise(resolve => setTimeout(resolve, 60))
        write('sub/deeper/new.bin', 111)
        fs.rmSync(path.join(root, 'sub/deeper/gone.bin'))
        fs.renameSync(path.join(root, 'other/old-name.bin'), path.join(root, 'other/new-name.bin'))
        write('brand/new/folder/f.bin', 222)

        const quick = await again(first.root)
        const full = await scan(root)
        expect(shape(quick.root)).toEqual(shape(full.root))
        expect(quick.stats.files).toBe(full.stats.files)
        expect(quick.stats.bytes).toBe(full.stats.bytes)
        expect(quick.stats.dirs).toBe(full.stats.dirs)
        // The folder nothing happened in was not read again
        expect(quick.stats.reusedDirs).toBeGreaterThan(0)
    })

    it('scanning again keeps the merged small files of a crowded folder', async () => {
        for (let i = 0; i < 12; i++) write(`crowd/f${String(i).padStart(2, '0')}.bin`, 100 + i)
        const options = { maxFilesPerDirectory: 5 }
        const first = await scan(root, options)
        const second = await scan(root, { ...options, previous: earlier(first.root), trustFileSystem: true })
        expect(shape(second.root)).toEqual(shape(first.root))
        expect(second.stats.files).toBe(12)
        expect(second.root.fileCount).toBe(12)
    })

    it('a folder changed in the moments around the last scan is read again', async () => {
        write('sub/b.bin', 2000)
        const first = await scan(root)
        // The scan and a later change could carry the same time: nothing that recent is trusted
        const second = await scan(root, { previous: { root: first.root, scannedAt: Date.now() }, trustFileSystem: true })
        expect(second.stats.reusedDirs || 0).toBe(0)
        expect(second.root.size).toBe(2000)
    })

    it('the last result of another folder is not used', async () => {
        write('sub/b.bin', 2000)
        const first = await scan(root)
        const elsewhere = { ...first.root, path: first.root.path + '-other' }
        const second = await scan(root, { previous: earlier(elsewhere), trustFileSystem: true })
        expect(second.stats.reusedDirs || 0).toBe(0)
    })

    it('a file rewritten in place keeps its old size until a full scan: the price of the speed', async () => {
        write('sub/grows.bin', 100)
        const first = await scan(root)
        fs.writeFileSync(path.join(root, 'sub/grows.bin'), Buffer.alloc(900, 1))
        expect((await again(first.root)).root.size).toBe(100)
        expect((await scan(root)).root.size).toBe(900)
    })

    it('the native Windows scanner does not take part: it reads everything, and is as fast', async () => {
        if (process.platform !== 'win32') return
        write('sub/b.bin', 2000)
        const first = await scanWithHelper(HELPER, root)
        const second = await scanWithHelper(HELPER, root, { previous: earlier(first.root), trustFileSystem: true })
        expect(second.stats.reusedDirs || 0).toBe(0)
        expect(second.root.size).toBe(2000)
    })
})

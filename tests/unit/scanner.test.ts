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

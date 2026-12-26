import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { scanDirectory, type DirectoryNode } from '../../electron/scanner'
import { configureScanStore, forgetScan, loadScan, saveScan } from '../../electron/scan-store'
import { packTree, unpackTree } from '../../src/lib/treeCodec'

let home: string
let folder: string

function write(relative: string, size: number) {
    const file = path.join(folder, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.alloc(size, 1))
}

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'spacescope-store-'))
    folder = path.join(home, 'scanned')
    fs.mkdirSync(folder)
    configureScanStore(path.join(home, 'userData'))
})
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

const scansKept = () => fs.readdirSync(path.join(home, 'userData', 'scans')).filter(name => name.endsWith('.scan'))

describe('kept scans', () => {
    it('a scan comes back from disk exactly as it was saved', async () => {
        write('a.bin', 1000)
        write('sub/b.bin', 2000)
        const { root, stats } = await scanDirectory(folder)
        await saveScan({ tree: packTree(root, path.sep), stats, scannedAt: 1234567 })

        const kept = await loadScan(folder)
        expect(kept).not.toBeNull()
        expect(kept!.scannedAt).toBe(1234567)
        expect(kept!.stats.files).toBe(2)
        expect(unpackTree(kept!.tree)).toEqual(unpackTree(packTree(root, path.sep)))
    })

    it('what comes back is good enough to skip the unchanged folders of the next scan', async () => {
        write('a.bin', 1000)
        write('sub/b.bin', 2000)
        write('sub/deeper/c.bin', 3000)
        const first = await scanDirectory(folder)
        await saveScan({ tree: packTree(first.root, path.sep), stats: first.stats, scannedAt: Date.now() + 60_000 })

        const kept = (await loadScan(folder))!
        const next = await scanDirectory(folder, {
            previous: { root: unpackTree(kept.tree) as DirectoryNode, scannedAt: kept.scannedAt },
            trustFileSystem: true,
        })
        // Every folder: times and paths survived the trip to disk and back unharmed
        expect(next.stats.reusedDirs).toBe(first.stats.dirs)
        expect(next.root.size).toBe(6000)
    })

    it('there is nothing for a folder that was never scanned, or was forgotten', async () => {
        write('a.bin', 10)
        expect(await loadScan(folder)).toBeNull()
        const { root, stats } = await scanDirectory(folder)
        await saveScan({ tree: packTree(root, path.sep), stats, scannedAt: 1 })
        expect(await loadScan(path.join(home, 'elsewhere'))).toBeNull()
        await forgetScan(folder)
        expect(await loadScan(folder)).toBeNull()
    })

    it('a damaged file is treated as no scan at all', async () => {
        write('a.bin', 10)
        const { root, stats } = await scanDirectory(folder)
        await saveScan({ tree: packTree(root, path.sep), stats, scannedAt: 1 })
        const [file] = scansKept()
        fs.writeFileSync(path.join(home, 'userData', 'scans', file), 'not a scan')
        expect(await loadScan(folder)).toBeNull()
    })

    it('only the scans used most recently are kept', async () => {
        for (let i = 0; i < 9; i++) {
            const other = path.join(home, `folder-${i}`)
            fs.mkdirSync(other)
            fs.writeFileSync(path.join(other, 'f.bin'), 'x')
            const { root, stats } = await scanDirectory(other)
            await saveScan({ tree: packTree(root, path.sep), stats, scannedAt: i })
            await new Promise(resolve => setTimeout(resolve, 20))
        }
        expect(scansKept().length).toBe(6)
        expect(await loadScan(path.join(home, 'folder-8'))).not.toBeNull()
    })
})

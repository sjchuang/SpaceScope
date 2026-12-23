import { describe, expect, it } from 'vitest'
import { deletionRisk, riskOf, type RiskNode } from '../../src/lib/deletionRisk'
import { runExpertTool, type ToolEnvironment } from '../../src/lib/expertTools'
import type { TreeNode } from '../../src/types'

const level = (path: string, isDirectory = false) => deletionRisk(path, isDirectory)?.level ?? null

describe('deletionRisk', () => {
    it('never lets Git data or the system go', () => {
        expect(level('C:\\Users\\ana\\work\\shop\\.git\\lfs\\objects\\4a\\0b\\4a0b6f94')).toBe('never')
        expect(level('C:\\Users\\ana\\work\\shop\\.git', true)).toBe('never')
        expect(deletionRisk('C:\\Users\\ana\\work\\shop\\.git\\index', false)?.note).toContain('repository C:\\Users\\ana\\work\\shop')
        expect(level('C:\\Windows\\System32\\ntoskrnl.exe')).toBe('never')
        expect(level('C:\\Program Files\\App\\app.dll')).toBe('never')
        expect(level('/usr/lib/libc.so')).toBe('never')
        expect(level('/home/ana/usr/notes.txt')).toBe(null)
    })

    it('treats a file inside an environment as a piece, and the environment as a whole', () => {
        const dll = deletionRisk('C:\\Users\\ana\\work\\horos\\.venv\\Lib\\site-packages\\torch\\lib\\torch_cpu.dll', false)
        expect(dll).toMatchObject({ level: 'piece', unit: 'C:\\Users\\ana\\work\\horos\\.venv' })
        expect(level('C:\\Users\\ana\\work\\app\\node_modules\\electron\\dist\\electron.exe')).toBe('piece')
        expect(level('/home/ana/app/node_modules/x/index.js')).toBe('piece')
        expect(deletionRisk('/home/ana/app/node_modules/x/index.js', false)?.unit).toBe('/home/ana/app/node_modules')
        expect(level('C:\\Users\\ana\\work\\horos\\.venv', true)).toBe('regenerable')
        expect(level('C:\\Users\\ana\\work\\app\\node_modules', true)).toBe('regenerable')
    })

    it('knows caches from work that cannot be made again', () => {
        expect(level('C:\\Users\\ana\\Unreal\\Game\\DerivedDataCache\\Compressed.ddp')).toBe('regenerable')
        expect(level('C:\\Users\\ana\\Unreal\\Game\\Intermediate\\CachedAssetRegistry\\a.bin')).toBe('regenerable')
        // A downloaded model in a cache comes back; a checkpoint from a training run does not
        expect(level('C:\\Users\\ana\\.cache\\huggingface\\hub\\models--x\\model.safetensors')).toBe('regenerable')
        expect(level('C:\\Users\\ana\\work\\horos\\runs\\20260918\\checkpoints\\last.ckpt')).toBe('ask')
        expect(level('C:\\Users\\ana\\work\\shop\\model\\model_best.pth')).toBe('ask')
        expect(level('C:\\Users\\ana\\Documents\\passwords.kdbx')).toBe('ask')
        expect(level('C:\\Users\\ana\\AppData\\Local\\Temp\\run\\last.ckpt')).toBe('ask')
        expect(level('C:\\Users\\ana\\AppData\\Local\\Temp\\run\\log.txt')).toBe('regenerable')
        expect(level('C:\\Users\\ana\\Downloads\\setup.exe')).toBe(null)
        expect(level('C:\\Users\\ana\\Videos\\holiday.mp4')).toBe(null)
    })
})

describe('the expert and risky items', () => {
    const MB = 1024 * 1024
    const file = (path: string, size: number): TreeNode => ({ name: path.split('\\').pop()!, path, size, type: 'file', createdAt: 0, modifiedAt: 0 })
    const folder = (path: string, children: TreeNode[]): TreeNode => ({
        name: path.split('\\').pop()!, path, type: 'directory', createdAt: 0, modifiedAt: 0, children,
        size: children.reduce((sum, c) => sum + c.size, 0), fileCount: children.length,
    })
    const root = folder('C:\\Work', [
        folder('C:\\Work\\.venv', [folder('C:\\Work\\.venv\\Lib', [file('C:\\Work\\.venv\\Lib\\torch_cpu.dll', 214 * MB)])]),
        folder('C:\\Work\\.git', [file('C:\\Work\\.git\\pack', 106 * MB)]),
        folder('C:\\Work\\runs', [file('C:\\Work\\runs\\last.ckpt', 461 * MB)]),
        folder('C:\\Work\\Cache', [file('C:\\Work\\Cache\\data.bin', 900 * MB)]),
    ])
    const setup = () => {
        const asked: string[][] = []
        const env: ToolEnvironment = {
            root, separator: '\\', analyses: new Map(), readText: async () => null, now: 0,
            actions: {
                show: () => {}, reveal: async () => {}, colorBy: () => true,
                openRecycleBin: async () => true,
                trash: async nodes => {
                    asked.push(nodes.map(n => n.path))
                    return { cancelled: false, trashed: nodes.map(n => n.path), failed: [], freedBytes: nodes.reduce((sum, n) => sum + n.size, 0) }
                },
            },
        }
        return { asked, act: (name: string, args: Record<string, unknown> = {}) => runExpertTool(env, name, args) }
    }

    it('is told about the risk with every item it sees', async () => {
        const text = await setup().act('largest_files', { path: 'C:/Work' })
        expect(text).toMatch(/data\.bin \| 900 MB.*caution: cache/)
        expect(text).toMatch(/last\.ckpt \| 461 MB.*caution: model weights or a training checkpoint/)
        expect(text).toMatch(/torch_cpu\.dll \| 214 MB.*caution: not on its own: one piece of the dependency folder C:\\Work\\\.venv/)
        expect(text).toMatch(/pack \| 106 MB.*caution: never delete: Git's own data/)
    })

    it('cannot delete Git data or single files of an environment, and says what it left alone', async () => {
        const { asked, act } = setup()
        const mixed = await act('move_to_recycle_bin', { paths: ['C:/Work/Cache/data.bin', 'C:/Work/.venv/Lib/torch_cpu.dll', 'C:/Work/.git/pack'] })
        expect(asked).toEqual([['C:\\Work\\Cache\\data.bin']])
        expect(mixed).toContain('The user confirmed. 1 item was moved to the Recycle Bin')
        expect(mixed).toContain('Refused, not deleted')
        expect(mixed).toContain('- C:\\Work\\.venv\\Lib\\torch_cpu.dll: not on its own')
        expect(mixed).toContain('- C:\\Work\\.git\\pack: never delete')

        const none = await act('move_to_recycle_bin', { paths: ['C:/Work/.git'] })
        expect(none).toContain('Nothing was deleted and the user was not asked.')
        expect(asked.length).toBe(1)

        // The whole environment may go, and so may the user's own checkpoint once they asked: the confirmation warns them
        await act('move_to_recycle_bin', { paths: ['C:/Work/.venv', 'C:/Work/runs/last.ckpt'] })
        expect(asked[1]).toEqual(['C:\\Work\\.venv', 'C:\\Work\\runs\\last.ckpt'])
    })

    it('opens the Recycle Bin and is clear that nothing was emptied', async () => {
        expect(await setup().act('open_recycle_bin')).toContain('Nothing was emptied')
    })
})

describe('folders are judged by what is in them', () => {
    const file = (path: string, size = 1024 * 1024): RiskNode => ({ name: path.split('\\').pop()!, path, size, type: 'file' })
    const folder = (path: string, children: RiskNode[] = []): RiskNode => ({ name: path.split('\\').pop()!, path, size: 0, type: 'directory', children })

    it('a project is a place of work even when it lies in a scratch folder', () => {
        const project = folder('C:\\Temp\\shop', [folder('C:\\Temp\\shop\\.git'), folder('C:\\Temp\\shop\\model', [file('C:\\Temp\\shop\\model\\best.pth', 100 * 1024 * 1024)])])
        expect(riskOf(project)).toMatchObject({ level: 'ask', kind: 'work' })
        expect(riskOf(project)?.note).toContain('1 Git repository')
        expect(riskOf(project)?.note).toContain('1 model, checkpoint or data file (100 MB)')
        expect(riskOf(folder('C:\\Work', [project]))?.kind).toBe('work')
        const game = folder('C:\\Work\\Game', [file('C:\\Work\\Game\\Game.uproject'), folder('C:\\Work\\Game\\DerivedDataCache', [file('C:\\Work\\Game\\DerivedDataCache\\c.ddp')])])
        expect(riskOf(game)?.note).toContain('1 project file')
        expect(riskOf(game.children![1])?.level).toBe('regenerable')
    })

    it('caches and dependencies stay removable, whatever models were downloaded into them', () => {
        expect(riskOf(folder('C:\\Work\\app\\node_modules', [folder('C:\\Work\\app\\node_modules\\x', [file('C:\\Work\\app\\node_modules\\x\\a.onnx')])]))?.level).toBe('regenerable')
        const withCache = folder('C:\\Work\\notes', [folder('C:\\Work\\notes\\.cache', [file('C:\\Work\\notes\\.cache\\m.safetensors')]), file('C:\\Work\\notes\\a.txt')])
        expect(riskOf(withCache)).toBe(null)
        expect(riskOf(folder('C:\\Work\\Game\\DerivedDataCache', [file('C:\\Work\\Game\\DerivedDataCache\\c.ddp')]))?.level).toBe('regenerable')
        expect(riskOf(file('C:\\Work\\runs\\last.ckpt'))?.level).toBe('ask')
    })
})

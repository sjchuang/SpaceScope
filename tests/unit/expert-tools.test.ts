import { describe, expect, it } from 'vitest'
import { EXPERT_TOOLS, describeScan, extensionOf, resolveNode, runExpertTool, type ToolEnvironment } from '../../src/lib/expertTools'
import type { TreeNode } from '../../src/types'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 23)
const MB = 1024 * 1024

const file = (path: string, size: number, ageDays = 10, extra: Partial<TreeNode> = {}): TreeNode => ({
    name: path.split('\\').pop()!, path, size, type: 'file', createdAt: NOW - ageDays * DAY, modifiedAt: NOW - ageDays * DAY, ...extra,
})
const folder = (path: string, children: TreeNode[]): TreeNode => ({
    name: path.split('\\').pop() || path, path, type: 'directory', createdAt: NOW - 500 * DAY, modifiedAt: NOW - DAY,
    children: [...children].sort((a, b) => b.size - a.size),
    size: children.reduce((sum, c) => sum + c.size, 0),
    fileCount: children.reduce((sum, c) => sum + (c.type === 'directory' ? c.fileCount || 0 : c.aggregate || 1), 0),
})

const root = folder('C:\\Data', [
    folder('C:\\Data\\Downloads', [
        file('C:\\Data\\Downloads\\setup.exe', 300 * MB, 700),
        file('C:\\Data\\Downloads\\movie.MP4', 900 * MB, 30),
        file('C:\\Data\\Downloads\\notes.txt', 2000, 5),
    ]),
    folder('C:\\Data\\Projects', [
        folder('C:\\Data\\Projects\\app', [
            folder('C:\\Data\\Projects\\app\\node_modules', [
                file('C:\\Data\\Projects\\app\\node_modules\\big.js', 40 * MB),
                file('C:\\Data\\Projects\\app\\node_modules\\*', 10 * MB, 0, { name: '900 smaller files', aggregate: 900, modifiedAt: 0, createdAt: 0 }),
            ]),
            file('C:\\Data\\Projects\\app\\main.ts', 5000),
        ]),
        folder('C:\\Data\\Projects\\old', [folder('C:\\Data\\Projects\\old\\node_modules', [file('C:\\Data\\Projects\\old\\node_modules\\x.js', 20 * MB, 900)])]),
    ]),
    folder('C:\\Data\\Backup', [file('C:\\Data\\Backup\\movie.mp4', 900 * MB, 400), file('C:\\Data\\Backup\\setup.exe', 300 * MB, 700)]),
    folder('C:\\Data\\Empty', []),
    file('C:\\Data\\README', 100),
])

const texts: Record<string, string | null> = { 'C:\\Data\\Downloads\\notes.txt': 'Remember the milk.', 'C:\\Data\\Downloads\\setup.exe': null }
const env: ToolEnvironment = {
    root,
    separator: '\\',
    analyses: new Map([['C:\\Data\\Downloads\\setup.exe', {
        id: '1', path: 'C:\\Data\\Downloads\\setup.exe', name: 'setup.exe', size: 300 * MB, type: 'file', extension: 'exe',
        modifiedAt: 0, summary: 'Installer', importance: 8, category: 'installer', analyzedAt: 0,
    }]]),
    readText: async (path) => texts[path] ?? null,
    now: NOW,
}
const run = (name: string, args: Record<string, unknown> = {}) => runExpertTool(env, name, args)

describe('resolveNode', () => {
    it('understands the sloppy ways a model writes paths', () => {
        const downloads = root.children![0].path === 'C:\\Data\\Downloads' ? root.children![0] : root.children!.find(c => c.name === 'Downloads')!
        for (const spelling of ['C:\\Data\\Downloads', 'c:/data/downloads/', 'C:\\Data\\Downloads\\', 'Downloads', '\\Downloads', '`C:\\Data\\Downloads`']) {
            expect(resolveNode(env, spelling), spelling).toBe(downloads)
        }
        expect(resolveNode(env, '')).toBe(root)
        expect(resolveNode(env, 'C:\\Data\\')).toBe(root)
        expect(resolveNode(env, 'C:\\Data\\Projects\\app\\main.ts')?.name).toBe('main.ts')
    })

    it('finds nothing outside the scan or for things that do not exist', () => {
        expect(resolveNode(env, 'C:\\Windows')).toBeNull()
        expect(resolveNode(env, 'C:\\Data\\..\\Windows')).toBeNull()
        expect(resolveNode(env, 'C:\\Data\\Downloads\\missing.bin')).toBeNull()
        // The placeholder for merged files is not something to point at
        expect(resolveNode(env, 'C:\\Data\\Projects\\app\\node_modules\\900 smaller files')).toBeNull()
    })

    it('works for a drive root and for forward-slash systems', () => {
        const drive: ToolEnvironment = { ...env, root: folder('C:\\', [folder('C:\\Users', [file('C:\\Users\\a.txt', 1)])]) }
        expect(resolveNode(drive, 'C:\\Users\\a.txt')?.name).toBe('a.txt')
        expect(resolveNode(drive, 'C:')).toBe(drive.root)
        const posix: ToolEnvironment = {
            ...env, separator: '/',
            root: { name: 'home', path: '/home', type: 'directory', size: 1, fileCount: 1, createdAt: 0, modifiedAt: 0,
                children: [{ name: 'a.txt', path: '/home/a.txt', type: 'file', size: 1, createdAt: 0, modifiedAt: 0 }] },
        }
        expect(resolveNode(posix, '/home/a.txt')?.name).toBe('a.txt')
        expect(resolveNode(posix, '/etc/passwd')).toBeNull()
    })
})

describe('expert tools', () => {
    it('list_folder shows entries largest first, with scores and what was left out', async () => {
        const text = await run('list_folder', { path: 'C:\\Data\\Downloads' })
        const lines = text.split('\n')
        expect(lines[0]).toContain('1.17 GB in 3 files')
        expect(lines[1]).toContain('movie.MP4 | 900 MB')
        expect(lines[2]).toContain('setup.exe | 300 MB | modified 2025-01-22 | importance 8/100 (installer)')

        const limited = await run('list_folder', { path: 'C:\\Data', limit: 2 })
        expect(limited).toMatch(/…and 3 more entries totalling/)
        expect(await run('list_folder', { path: 'C:\\Data\\Projects\\app\\node_modules' })).toContain('(900 smaller files, not listed individually) | 10.0 MB')
        expect(await run('list_folder', { path: 'C:\\Data\\Empty' })).toContain('is empty')
    })

    it('explains itself when a path is wrong, so the model can correct course', async () => {
        expect(await run('list_folder', { path: 'C:\\Nope' })).toMatch(/There is no "C:\\Nope" in the scan.*list_folder/)
        expect(await run('list_folder', { path: 'C:\\Data\\README' })).toContain('is a file, not a folder')
        expect(await run('no_such_tool')).toContain('no tool called')
        expect(await run('list_folder', {})).toContain('C:\\Data — ')
    })

    it('largest_files looks through every level', async () => {
        const text = await run('largest_files', { limit: 3 })
        const found = text.split('\n').slice(1).map(line => line.split(' | ')[0])
        // The two movies are the same size, as are the two installers: only the ranking by size is fixed
        expect(found.slice(0, 2).sort()).toEqual(['- C:\\Data\\Backup\\movie.mp4', '- C:\\Data\\Downloads\\movie.MP4'])
        expect(found[2]).toMatch(/setup\.exe$/)
        expect(found).toHaveLength(3)
    })

    it('find_items searches by name and extension without counting things twice', async () => {
        const modules = await run('find_items', { name_contains: 'NODE_MODULES', kind: 'folder' })
        expect(modules).toContain('2 matches below C:\\Data, 70.0 MB in total')
        expect(modules).toContain('C:\\Data\\Projects\\app\\node_modules\\ | 50.0 MB | 901 files')

        const videos = await run('find_items', { extension: '.mp4' })
        expect(videos).toContain('2 matches')
        expect(videos).toContain('1.76 GB in total')

        expect(await run('find_items', { min_size_mb: 250, kind: 'file', path: 'Backup' })).toContain('2 matches below C:\\Data\\Backup')
        expect(await run('find_items', {})).toContain('Give at least one of')
        expect(await run('find_items', { name_contains: 'zzz' })).toContain('Nothing below')
    })

    it('file_types groups by extension, whatever the letter case', async () => {
        const text = await run('file_types')
        const lines = text.split('\n')
        expect(lines[1]).toMatch(/^- \.mp4 \| 1\.76 GB \(.*%\) \| 2 files$/)
        expect(lines[2]).toMatch(/^- \.exe \| 600 MB/)
        expect(text).toContain('(small files not listed individually) | 10.0 MB')
        expect(text).toContain('(no extension) | 100 B')
    })

    it('old_files only reports files past the age that was asked for', async () => {
        const text = await run('old_files', { older_than_days: 365 })
        expect(text).toContain('4 files below C:\\Data were last modified more than 365 days ago')
        expect(text).not.toContain('Downloads\\movie.MP4')
        expect(await run('old_files', { older_than_days: 5000 })).toContain('No files')
    })

    it('possible_duplicates pairs files with the same name and size', async () => {
        const text = await run('possible_duplicates')
        expect(text).toContain('2 groups')
        expect(text).toContain('free about 1.17 GB')
        expect(text).toMatch(/- movie\.mp4 \| 900 MB each \| 2 copies/i)
        expect(text).toContain('    C:\\Data\\Backup\\setup.exe')
        expect(await run('possible_duplicates', { min_size_mb: 5000 })).toContain('No files')
    })

    it('read_text_file shows text and refuses the rest', async () => {
        expect(await run('read_text_file', { path: 'C:\\Data\\Downloads\\notes.txt' })).toContain('Remember the milk.')
        expect(await run('read_text_file', { path: 'C:\\Data\\Downloads\\setup.exe' })).toContain('not a text file')
        expect(await run('read_text_file', { path: 'C:\\Data\\Downloads' })).toContain('is a folder')
        expect(await run('read_text_file', { path: 'C:\\secret.txt' })).toContain('There is no')
    })

    it('every tool that is offered to the model can actually be run', async () => {
        for (const tool of EXPERT_TOOLS) {
            expect(await run(tool.function.name, { path: 'C:\\Data' }), tool.function.name).not.toContain('no tool called')
        }
    })
})

describe('tools that act in the app', () => {
    const acting = (overrides: Partial<NonNullable<ToolEnvironment['actions']>> = {}) => {
        const log: string[] = []
        const actions: NonNullable<ToolEnvironment['actions']> = {
            show: node => { log.push(`show ${node.path}`) },
            reveal: async node => { log.push(`reveal ${node.path}`) },
            trash: async nodes => {
                log.push(`trash ${nodes.map(n => n.name).join(',')}`)
                return { cancelled: false, trashed: nodes.map(n => n.path), failed: [], freedBytes: nodes.reduce((sum, n) => sum + n.size, 0) }
            },
            colorBy: mode => { log.push(`color ${mode}`); return true },
            ...overrides,
        }
        return { log, act: (name: string, args: Record<string, unknown>) => runExpertTool({ ...env, actions }, name, args) }
    }

    it('show_item and open_in_file_manager act on the item that was meant', async () => {
        const { log, act } = acting()
        expect(await act('show_item', { path: 'c:/data/downloads' })).toContain('The app now shows the folder C:\\Data\\Downloads')
        expect(await act('show_item', { path: 'C:\\Data\\README' })).toContain('is now selected')
        expect(await act('open_in_file_manager', { path: 'Backup' })).toContain('C:\\Data\\Backup highlighted')
        expect(await act('show_item', { path: 'C:\\Windows' })).toContain('cannot be shown')
        expect(log).toEqual(['show C:\\Data\\Downloads', 'show C:\\Data\\README', 'reveal C:\\Data\\Backup'])
    })

    it('move_to_recycle_bin reports what the user decided', async () => {
        const confirmed = acting()
        const done = await confirmed.act('move_to_recycle_bin', { paths: ['C:\\Data\\Downloads\\setup.exe', 'C:\\Data\\Empty', 'C:\\Data\\ghost.bin'] })
        expect(done).toContain('The user confirmed. 2 items were moved to the Recycle Bin, freeing 300 MB')
        expect(done).toContain('- C:\\Data\\Downloads\\setup.exe')
        expect(done).toContain('Not found: "C:\\Data\\ghost.bin" is not in the scan')
        expect(confirmed.log).toEqual(['trash setup.exe,Empty'])

        const declined = acting({ trash: async () => ({ cancelled: true, trashed: [], failed: [], freedBytes: 0 }) })
        expect(await declined.act('move_to_recycle_bin', { paths: 'C:\\Data\\README' })).toContain('chose not to delete. Nothing was changed.')

        const failing = acting({ trash: async nodes => ({ cancelled: false, trashed: [], failed: [{ path: nodes[0].path, message: 'in use' }], freedBytes: 0 }) })
        expect(await failing.act('move_to_recycle_bin', { paths: '["C:\\\\Data\\\\README"]' })).toContain('C:\\Data\\README: in use')
    })

    it('never offers the scanned folder itself, nothing, or too much for deletion', async () => {
        const { log, act } = acting()
        expect(await act('move_to_recycle_bin', { paths: ['C:\\Data'] })).toContain('is the scanned folder itself')
        expect(await act('move_to_recycle_bin', { paths: ['C:\\Windows\\System32'] })).toContain('Nothing was deleted')
        expect(await act('move_to_recycle_bin', {})).toContain('Give the full paths')
        expect(await act('move_to_recycle_bin', { paths: Array.from({ length: 51 }, (_, i) => `C:\\Data\\f${i}`) })).toContain('more than 50')
        expect(log).toEqual([])
    })

    it('color_chart says so when there are no scores to colour by', async () => {
        expect(await acting().act('color_chart', { by: 'importance' })).toContain('now coloured by importance')
        expect(await acting({ colorBy: () => false }).act('color_chart', { by: 'importance' })).toContain('no importance scores yet')
    })

    it('does nothing when there is no app to act in', async () => {
        expect(await run('show_item', { path: 'C:\\Data' })).toBe('This cannot be done right now.')
        expect(await run('move_to_recycle_bin', { paths: ['C:\\Data\\README'] })).toBe('This cannot be done right now.')
    })
})

describe('describeScan', () => {
    it('tells the model what was scanned, where the user is and what is selected', () => {
        const projects = root.children!.find(c => c.name === 'Projects')!
        const text = describeScan({ env, platform: 'win32', skipped: 3, folders: 9, viewRoot: projects, selected: projects.children![0] })
        expect(text).toContain('Today is 2026-12-23. The computer runs Windows.')
        expect(text).toContain('Scanned folder: C:\\Data — 2.41 GB in 909 files and 9 folders. 3 folders could not be read')
        expect(text).toContain('The user is currently looking inside: C:\\Data\\Projects')
        expect(text).toContain('The user has selected: C:\\Data\\Projects\\app\\')
        expect(text).toContain('- C:\\Data\\Downloads\\ | 1.17 GB | 3 files')
    })
})

describe('extensionOf', () => {
    it('reads extensions the way people mean them', () => {
        expect(extensionOf('a.TXT')).toBe('txt')
        expect(extensionOf('archive.tar.gz')).toBe('gz')
        expect(extensionOf('.gitignore')).toBe('')
        expect(extensionOf('README')).toBe('')
        expect(extensionOf('trailing.')).toBe('')
    })
})

import { describe, expect, it } from 'vitest'
import { buildParentMap, findByPath, isInside, largestFiles, pathTo, removeNodes } from '../../src/lib/tree'
import { fileKind, formatBytes, formatPercent, previewKind, splitPath, toFileUrl } from '../../src/lib/format'
import { resolveLanguage, STRINGS, translate } from '../../src/i18n'
import type { TreeNode } from '../../src/types'

const file = (path: string, size: number, extra: Partial<TreeNode> = {}): TreeNode =>
    ({ name: path.split('/').pop()!, path, size, type: 'file', createdAt: 1, modifiedAt: 1, ...extra })

const dir = (path: string, children: TreeNode[]): TreeNode => ({
    name: path.split('/').pop()!, path, type: 'directory', createdAt: 1, modifiedAt: 1,
    children: [...children].sort((a, b) => b.size - a.size),
    size: children.reduce((sum, c) => sum + c.size, 0),
    fileCount: children.reduce((sum, c) => sum + (c.type === 'directory' ? c.fileCount || 0 : c.aggregate || 1), 0),
})

function sample() {
    return dir('/r', [
        dir('/r/a', [file('/r/a/big.bin', 500), file('/r/a/small.txt', 20), dir('/r/a/inner', [file('/r/a/inner/x.bin', 300)])]),
        dir('/r/ab', [file('/r/ab/y.bin', 50)]),
        file('/r/top.bin', 100),
        file('/r/*', 30, { aggregate: 12 }),
    ])
}

describe('tree helpers', () => {
    it('finds nodes by path, including ones whose path is a prefix of a sibling', () => {
        const root = sample()
        expect(findByPath(root, '/r')).toBe(root)
        expect(findByPath(root, '/r/ab/y.bin')?.size).toBe(50)
        expect(findByPath(root, '/r/a/inner/x.bin')?.size).toBe(300)
        expect(findByPath(root, '/r/missing')).toBeNull()
    })

    it('knows the chain from the root to a node', () => {
        const root = sample()
        const parents = buildParentMap(root)
        const leaf = findByPath(root, '/r/a/inner/x.bin')!
        expect(pathTo(leaf, parents).map(n => n.name)).toEqual(['r', 'a', 'inner', 'x.bin'])
        expect(isInside(findByPath(root, '/r/a')!, leaf, parents)).toBe(true)
        expect(isInside(findByPath(root, '/r/ab')!, leaf, parents)).toBe(false)
    })

    it('removes a file and fixes every size and count above it', () => {
        const root = sample()
        const parents = buildParentMap(root)
        const before = root.size
        expect(removeNodes(root, parents, ['/r/a/inner/x.bin'])).toBe(300)
        expect(root.size).toBe(before - 300)
        expect(findByPath(root, '/r/a')!.size).toBe(520)
        expect(findByPath(root, '/r/a/inner')!.size).toBe(0)
        expect(findByPath(root, '/r/a/inner')!.fileCount).toBe(0)
        expect(root.fileCount).toBe(17 - 1)
        expect(findByPath(root, '/r/a/inner/x.bin')).toBeNull()
    })

    it('removes a whole folder, re-sorts its siblings, and never removes the root', () => {
        const root = sample()
        const parents = buildParentMap(root)
        expect(removeNodes(root, parents, ['/r/a', '/r', '/r/nope'])).toBe(820)
        expect(root.size).toBe(180)
        expect(root.children!.map(c => c.name)).toEqual(['top.bin', 'ab', '*'])
        expect(root.fileCount).toBe(14)
    })

    it('lists the largest real files and skips placeholders', () => {
        const root = sample()
        expect(largestFiles(root, 3).map(n => n.name)).toEqual(['big.bin', 'x.bin', 'top.bin'])
        expect(largestFiles(root, 100).some(n => n.aggregate)).toBe(false)
        expect(largestFiles(root, 100)).toHaveLength(5)
    })
})

describe('formatting', () => {
    it('formats sizes with sensible precision', () => {
        expect(formatBytes(0)).toBe('0 B')
        expect(formatBytes(-5)).toBe('0 B')
        expect(formatBytes(512)).toBe('512 B')
        expect(formatBytes(1536)).toBe('1.50 KB')
        expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB')
        expect(formatBytes(403.54 * 1024 * 1024)).toBe('404 MB')
        expect(formatBytes(2 * 1024 ** 4)).toBe('2.00 TB')
    })

    it('formats shares of a whole', () => {
        expect(formatPercent(0, 100)).toBe('0%')
        expect(formatPercent(1, 0)).toBe('0%')
        expect(formatPercent(1, 100000)).toBe('<0.1%')
        expect(formatPercent(5, 100)).toBe('5.0%')
        expect(formatPercent(37, 100)).toBe('37%')
    })

    it('builds file URLs for Windows, UNC and POSIX paths', () => {
        expect(toFileUrl('C:\\Users\\a b\\pic #1.png')).toBe('file:///C:/Users/a%20b/pic%20%231.png')
        expect(toFileUrl('\\\\server\\share\\x.png')).toBe('file://server/share/x.png')
        expect(toFileUrl('/home/u/what?.png')).toBe('file:///home/u/what%3F.png')
        expect(toFileUrl('C:\\報告.png')).toBe(`file:///C:/${encodeURIComponent('報告')}.png`)
    })

    it('splits paths into breadcrumb pieces', () => {
        expect(splitPath('C:\\Users\\bruce')).toEqual(['C:\\', 'Users', 'bruce'])
        expect(splitPath('C:\\')).toEqual(['C:\\'])
        expect(splitPath('\\\\nas\\media\\films')).toEqual(['\\\\nas\\media', 'films'])
        expect(splitPath('/home/u')).toEqual(['/', 'home', 'u'])
    })

    it('classifies files', () => {
        expect(fileKind('a.JPG')).toBe('image')
        expect(fileKind('a.tar.gz')).toBe('archive')
        expect(fileKind('noext')).toBe('other')
        expect(previewKind('clip.mp4')).toBe('video')
        expect(previewKind('notes.md')).toBe('text')
    })
})

describe('translations', () => {
    it('has every string in every language, with the same placeholders', () => {
        const placeholders = (text: string) => (text.match(/\{\w+\}/g) || []).sort().join(',')
        for (const key of Object.keys(STRINGS.en) as (keyof typeof STRINGS.en)[]) {
            expect(STRINGS['zh-TW'][key], `zh-TW is missing ${String(key)}`).toBeTruthy()
            expect(placeholders(STRINGS['zh-TW'][key]), `placeholders of ${String(key)}`).toBe(placeholders(STRINGS.en[key]))
        }
        expect(Object.keys(STRINGS['zh-TW']).sort()).toEqual(Object.keys(STRINGS.en).sort())
    })

    it('fills in placeholders and falls back sensibly', () => {
        expect(translate('en', 'chart.others', { count: 3 })).toBe('3 smaller items')
        expect(translate('zh-TW', 'chart.others', { count: 3 })).toBe('3 個較小的項目')
        expect(translate('en', 'category.made-up' as never, undefined, 'made-up')).toBe('made-up')
    })

    it('picks a language from the system locale', () => {
        expect(resolveLanguage('auto', 'zh-TW')).toBe('zh-TW')
        expect(resolveLanguage('auto', 'zh-CN')).toBe('zh-TW')
        expect(resolveLanguage('auto', 'en-US')).toBe('en')
        expect(resolveLanguage('auto', 'ja')).toBe('en')
        expect(resolveLanguage('en', 'zh-TW')).toBe('en')
    })
})

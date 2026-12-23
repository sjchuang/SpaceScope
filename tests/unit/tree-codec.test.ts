import { describe, expect, it } from 'vitest'
import { packTree, unpackTree } from '../../src/lib/treeCodec'
import type { TreeNode } from '../../src/types'

const file = (path: string, size: number, extra: Partial<TreeNode> = {}): TreeNode => ({
    name: path.split('\\').pop()!, path, size, type: 'file', createdAt: 1700000000123.5, modifiedAt: 1700000001000, ...extra,
})
const folder = (path: string, children: TreeNode[], name = path.split('\\').pop()!): TreeNode => ({
    name, path, type: 'directory', createdAt: 5, modifiedAt: 6, children,
    size: children.reduce((sum, c) => sum + c.size, 0),
    fileCount: children.reduce((sum, c) => sum + (c.type === 'directory' ? c.fileCount || 0 : c.aggregate || 1), 0),
})

describe('packTree / unpackTree', () => {
    it('gives back exactly the tree that went in', () => {
        const tree = folder('C:\\data', [
            folder('C:\\data\\big', [
                file('C:\\data\\big\\video.mp4', 5e9),
                folder('C:\\data\\big\\empty', []),
                file('C:\\data\\big\\報告 文件.txt', 12),
            ]),
            file('C:\\data\\crowded-placeholder', 0),
            folder('C:\\data\\crowded', [
                file('C:\\data\\crowded\\a.bin', 100),
                file('C:\\data\\crowded\\*', 4242, { name: '37 smaller files', aggregate: 37, createdAt: 0, modifiedAt: 0 }),
            ]),
            file('C:\\data\\zero.txt', 0),
        ])
        expect(unpackTree(packTree(tree, '\\'))).toEqual(tree)
    })

    it('handles a drive root, whose path already ends with the separator', () => {
        const tree = folder('C:\\', [file('C:\\pagefile.sys', 8e9), folder('C:\\Users', [file('C:\\Users\\a.txt', 1)])], 'C:\\')
        expect(unpackTree(packTree(tree, '\\'))).toEqual(tree)
    })

    it('works with forward slashes', () => {
        const tree: TreeNode = {
            name: 'home', path: '/home', type: 'directory', size: 3, fileCount: 1, createdAt: 1, modifiedAt: 2,
            children: [{ name: 'a b.txt', path: '/home/a b.txt', size: 3, type: 'file', createdAt: 3, modifiedAt: 4 }],
        }
        expect(unpackTree(packTree(tree, '/'))).toEqual(tree)
    })

    it('survives folders nested far deeper than the call stack', () => {
        const tree = folder('C:\\r', [])
        let current = tree
        for (let i = 0; i < 20000; i++) {
            const next = folder(current.path + '\\d', [])
            current.children!.push(next)
            current = next
        }
        const copy = unpackTree(packTree(tree, '\\'))
        let depth = 0
        for (let n: TreeNode | undefined = copy; n; n = n.children?.[0]) depth++
        expect(depth).toBe(20001)
    })
})

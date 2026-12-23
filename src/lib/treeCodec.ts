// A scan of a whole drive is a tree of a million nodes. Sent between the main process and the
// window as ordinary objects, copying it takes longer than the scan itself. Packed into a few
// flat arrays it crosses in a fraction of a second.
import type { TreeNode } from '../types'

/** Nodes in the order a depth-first walk meets them (a folder, then everything inside it) */
export interface PackedTree {
    rootPath: string
    separator: string
    /** Every name, joined by NAME_SEPARATOR */
    names: string
    sizes: Float64Array
    created: Float64Array
    modified: Float64Array
    /** Folders: number of direct children. Files: NOT_A_FOLDER */
    childCounts: Uint32Array
    /** Folders: files below at any depth. Placeholders for merged files: how many they stand for */
    counts: Uint32Array
}

/** Cannot be part of a file name on any system */
const NAME_SEPARATOR = '\0'
const NOT_A_FOLDER = 0xFFFFFFFF

export function packTree(root: TreeNode, separator: string): PackedTree {
    let total = 0
    const count: TreeNode[] = [root]
    while (count.length) {
        const node = count.pop()!
        total++
        if (node.children) for (const child of node.children) count.push(child)
    }

    const names: string[] = new Array(total)
    const sizes = new Float64Array(total)
    const created = new Float64Array(total)
    const modified = new Float64Array(total)
    const childCounts = new Uint32Array(total)
    const counts = new Uint32Array(total)

    let index = 0
    const stack: TreeNode[] = [root]
    while (stack.length) {
        const node = stack.pop()!
        names[index] = node.name
        sizes[index] = node.size
        created[index] = node.createdAt
        modified[index] = node.modifiedAt
        if (node.children) {
            childCounts[index] = node.children.length
            counts[index] = node.fileCount || 0
            // Pushed backwards so the first child is the next node written
            for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
        } else {
            childCounts[index] = NOT_A_FOLDER
            counts[index] = node.aggregate || 0
        }
        index++
    }

    return { rootPath: root.path, separator, names: names.join(NAME_SEPARATOR), sizes, created, modified, childCounts, counts }
}

export function unpackTree(packed: PackedTree): TreeNode {
    const { separator, sizes, created, modified, childCounts, counts } = packed
    const names = packed.names.split(NAME_SEPARATOR)
    const join = (parent: string, name: string) => parent.endsWith(separator) ? parent + name : parent + separator + name

    let index = 0
    const read = (parentPath: string | null): TreeNode => {
        const i = index++
        const name = names[i]
        const isFolder = childCounts[i] !== NOT_A_FOLDER
        const node: TreeNode = {
            name,
            // The placeholder for merged files has a path that cannot belong to a real file
            path: parentPath === null ? packed.rootPath : join(parentPath, !isFolder && counts[i] ? '*' : name),
            size: sizes[i],
            type: isFolder ? 'directory' : 'file',
            createdAt: created[i],
            modifiedAt: modified[i],
        }
        if (isFolder) {
            node.fileCount = counts[i]
            node.children = []
        } else if (counts[i]) {
            node.aggregate = counts[i]
        }
        return node
    }

    // Without recursion: folders can be nested deeper than the call stack allows
    const root = read(null)
    const open: { node: TreeNode, remaining: number }[] = []
    if (root.children && childCounts[0] > 0) open.push({ node: root, remaining: childCounts[0] })
    while (open.length) {
        const top = open[open.length - 1]
        if (top.remaining === 0) {
            open.pop()
            continue
        }
        top.remaining--
        const childIndex = index
        const child = read(top.node.path)
        top.node.children!.push(child)
        if (child.children && childCounts[childIndex] > 0) open.push({ node: child, remaining: childCounts[childIndex] })
    }
    return root
}

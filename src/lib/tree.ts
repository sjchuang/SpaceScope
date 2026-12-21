import type { TreeNode } from '../types'

export type ParentMap = Map<TreeNode, TreeNode | null>

/** Who contains whom. The scan result only links downwards, navigation needs the way up too. */
export function buildParentMap(root: TreeNode): ParentMap {
    const parents: ParentMap = new Map([[root, null]])
    const stack = [root]
    while (stack.length) {
        const node = stack.pop()!
        for (const child of node.children || []) {
            parents.set(child, node)
            if (child.children) stack.push(child)
        }
    }
    return parents
}

/** From `top` (or the root) down to `node`, both included */
export function pathTo(node: TreeNode, parents: ParentMap, top?: TreeNode): TreeNode[] {
    const chain: TreeNode[] = []
    let current: TreeNode | null | undefined = node
    while (current) {
        chain.unshift(current)
        if (current === top) break
        current = parents.get(current)
    }
    return chain
}

export function findByPath(root: TreeNode, target: string): TreeNode | null {
    const stack = [root]
    while (stack.length) {
        const node = stack.pop()!
        if (node.path === target) return node
        // Only descend into folders that can contain the target
        for (const child of node.children || []) {
            if (child.path === target) return child
            if (child.children && target.startsWith(child.path)) stack.push(child)
        }
    }
    return null
}

/**
 * Remove the nodes with the given paths from the tree and fix the sizes and file counts
 * of every folder above them. Returns the number of bytes removed.
 */
export function removeNodes(root: TreeNode, parents: ParentMap, paths: Iterable<string>): number {
    let removedBytes = 0
    for (const target of paths) {
        const node = findByPath(root, target)
        if (!node || node === root) continue
        const parent = parents.get(node)
        if (!parent?.children) continue

        parent.children = parent.children.filter(c => c !== node)
        const files = node.type === 'directory' ? node.fileCount || 0 : node.aggregate || 1
        let ancestor: TreeNode | null | undefined = parent
        while (ancestor) {
            ancestor.size = Math.max(0, ancestor.size - node.size)
            ancestor.fileCount = Math.max(0, (ancestor.fileCount || 0) - files)
            ancestor.children?.sort((a, b) => b.size - a.size)
            ancestor = parents.get(ancestor)
        }
        parents.delete(node)
        removedBytes += node.size
    }
    return removedBytes
}

/** The biggest individual files anywhere below `root` */
export function largestFiles(root: TreeNode, limit: number): TreeNode[] {
    const top: TreeNode[] = []
    let threshold = 0
    const stack = [root]
    while (stack.length) {
        const node = stack.pop()!
        for (const child of node.children || []) {
            if (child.children) {
                // A folder smaller than the current cut-off cannot hold a file above it
                if (child.size > threshold) stack.push(child)
            } else if (!child.aggregate && child.size > threshold) {
                top.push(child)
                if (top.length >= limit * 2) {
                    top.sort((a, b) => b.size - a.size)
                    top.length = limit
                    threshold = top[limit - 1].size
                }
            }
        }
    }
    return top.sort((a, b) => b.size - a.size).slice(0, limit)
}

export function isInside(ancestor: TreeNode, node: TreeNode, parents: ParentMap): boolean {
    let current: TreeNode | null | undefined = node
    while (current) {
        if (current === ancestor) return true
        current = parents.get(current)
    }
    return false
}

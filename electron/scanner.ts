import fs from 'fs/promises'
import path from 'path'

export interface FileNode {
    name: string
    size: number
    path: string
    type: 'file'
    createdAt: number
    modifiedAt: number
}

export interface DirectoryNode {
    name: string
    size: number
    path: string
    type: 'directory'
    children: (FileNode | DirectoryNode)[]
    createdAt: number
    modifiedAt: number
}

export type ScanResult = DirectoryNode

export async function scanDirectory(dirPath: string): Promise<DirectoryNode> {
    // path.basename() is empty for a drive root such as "C:\" on Windows (or "/")
    const name = path.basename(dirPath) || dirPath
    // Root node stats - we should probably get them too, but for now init with defaults or fetch
    let rootStats: any = {}
    try { rootStats = await fs.stat(dirPath) } catch (e) { }

    const node: DirectoryNode = {
        name,
        path: dirPath,
        type: 'directory',
        size: 0,
        children: [],
        createdAt: rootStats.birthtimeMs || Date.now(),
        modifiedAt: rootStats.mtimeMs || Date.now()
    }

    try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true })

        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name)

            // Skip hidden files or specific system folders if needed
            if (entry.name.startsWith('.')) continue

            try {
                if (entry.isDirectory()) {
                    const childNode = await scanDirectory(fullPath)
                    node.children.push(childNode)
                    node.size += childNode.size
                } else if (entry.isFile()) {
                    const stats = await fs.stat(fullPath)
                    const fileNode: FileNode = {
                        name: entry.name,
                        path: fullPath,
                        size: stats.size,
                        type: 'file',
                        createdAt: stats.birthtimeMs,
                        modifiedAt: stats.mtimeMs
                    }
                    node.children.push(fileNode)
                    node.size += fileNode.size
                }
            } catch (err) {
                // Ignore permission errors or access issues for individual files
                console.warn(`Failed to access ${fullPath}:`, err)
            }
        }
    } catch (err) {
        console.error(`Failed to read directory ${dirPath}:`, err)
    }

    return node
}

// What the data management expert can do. Most tools read the scan that is open in the window.
// A few act in the app for the user: showing an item, opening it in the file manager, and asking
// to move items to the Recycle Bin, which always goes through the app's own confirmation.
import type { Analysis, TreeNode } from '../types'
import { formatBytes } from './format'
import { riskOf } from './deletionRisk'

export interface ToolEnvironment {
    /** The folder that was scanned */
    root: TreeNode
    /** `\` on Windows, `/` elsewhere */
    separator: string
    /** Importance scores from the AI analysis, by path */
    analyses: Map<string, Analysis>
    /** Start of a text file, or null when it cannot be shown */
    readText: (path: string) => Promise<string | null>
    now: number
    /** What the expert may do in the app. Left out where there is no app around (tests of the lookups). */
    actions?: ExpertActions
}

export interface TrashOutcome {
    /** The user closed the confirmation without deleting */
    cancelled: boolean
    trashed: string[]
    failed: { path: string, message: string }[]
    freedBytes: number
}

export interface ExpertActions {
    /** Bring an item into view: a folder becomes the centre of the chart, a file is selected */
    show: (node: TreeNode) => void
    /** Open the system's file manager with the item highlighted */
    reveal: (node: TreeNode) => Promise<void>
    /** Ask the user to confirm moving the items to the Recycle Bin, and report what happened */
    trash: (nodes: TreeNode[]) => Promise<TrashOutcome>
    /** Colour the chart by folder or by AI importance score; false when there are no scores yet */
    colorBy: (mode: 'folder' | 'importance') => boolean
    /** Open the system's Recycle Bin / Trash window; emptying it stays with the user */
    openRecycleBin?: () => Promise<boolean>
}

const optionalPath = { type: 'string', description: 'Full path of a folder inside the scan, written with forward slashes (C:/Users/me). Leave out for the whole scanned folder.' }

/** Tool definitions in the format Ollama expects */
export const EXPERT_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'list_folder',
            description: 'List what is directly inside a folder, largest first, with sizes, file counts, last modified dates and importance scores.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Full path of the folder.' },
                    limit: { type: 'integer', description: 'How many entries to return (default 30, at most 80).' },
                },
                required: ['path'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'largest_files',
            description: 'The biggest individual files anywhere below a folder.',
            parameters: {
                type: 'object',
                properties: { path: optionalPath, limit: { type: 'integer', description: 'How many files (default 20, at most 50).' } },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'find_items',
            description: 'Search files and folders by name, largest first. Use it to find things like "node_modules", installers (extension "exe"), or videos (extension "mp4").',
            parameters: {
                type: 'object',
                properties: {
                    name_contains: { type: 'string', description: 'Text the name must contain (case-insensitive).' },
                    extension: { type: 'string', description: 'File extension without the dot, for example "zip". Matches files only.' },
                    kind: { type: 'string', enum: ['file', 'folder', 'any'], description: 'What to look for (default any).' },
                    min_size_mb: { type: 'number', description: 'Only items at least this large, in megabytes.' },
                    path: optionalPath,
                    limit: { type: 'integer', description: 'How many results (default 25, at most 60).' },
                },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'file_types',
            description: 'How much space each kind of file takes below a folder, grouped by extension.',
            parameters: { type: 'object', properties: { path: optionalPath } },
        },
    },
    {
        type: 'function',
        function: {
            name: 'old_files',
            description: 'The biggest files that have not been modified for a long time.',
            parameters: {
                type: 'object',
                properties: {
                    older_than_days: { type: 'integer', description: 'Minimum age in days since last modification (default 365).' },
                    path: optionalPath,
                    limit: { type: 'integer', description: 'How many files (default 20, at most 50).' },
                },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'possible_duplicates',
            description: 'Groups of files that have the same name and the same size in different places, which usually means copies. Largest wasted space first.',
            parameters: {
                type: 'object',
                properties: { path: optionalPath, min_size_mb: { type: 'number', description: 'Ignore files smaller than this, in megabytes (default 1).' } },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'read_text_file',
            description: 'Read the beginning of a text file to find out what it is. Does not work for binary files.',
            parameters: { type: 'object', properties: { path: { type: 'string', description: 'Full path of the file.' } }, required: ['path'] },
        },
    },
    {
        type: 'function',
        function: {
            name: 'show_item',
            description: 'Navigate the app for the user: go into a folder (it becomes the centre of the chart and its contents are listed), or select a file so its details are shown. Use this when the user asks to open, go to, switch to or show something.',
            parameters: { type: 'object', properties: { path: { type: 'string', description: 'Full path of the folder or file.' } }, required: ['path'] },
        },
    },
    {
        type: 'function',
        function: {
            name: 'open_in_file_manager',
            description: 'Open the system file manager (Explorer / Finder) with a file or folder highlighted, so the user can work with it there.',
            parameters: { type: 'object', properties: { path: { type: 'string', description: 'Full path of the folder or file.' } }, required: ['path'] },
        },
    },
    {
        type: 'function',
        function: {
            name: 'move_to_recycle_bin',
            description: 'Delete files or folders for the user by moving them to the Recycle Bin / Trash. The app shows the user a confirmation with the list first, and nothing is deleted unless they agree. Only call this when the user has asked to delete these items. Items whose caution says "never delete" or "not on its own" are refused.',
            parameters: {
                type: 'object',
                properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Full paths of the items to delete (at most 50).' } },
                required: ['paths'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'open_recycle_bin',
            description: 'Open the Recycle Bin / Trash window for the user, so they can look through it, restore items, or empty it themselves. Call this straight away when they ask to empty, open or check the Recycle Bin: you cannot empty it, but you can put it in front of them.',
            parameters: { type: 'object', properties: {} },
        },
    },
    {
        type: 'function',
        function: {
            name: 'color_chart',
            description: 'Switch how the chart is coloured: by folder, or by the AI importance scores (red = safe to delete, green = keep).',
            parameters: { type: 'object', properties: { by: { type: 'string', enum: ['folder', 'importance'] } }, required: ['by'] },
        },
    },
] as const

export type ExpertToolName = typeof EXPERT_TOOLS[number]['function']['name']

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const day = (ms: number) => ms > 0 ? new Date(ms).toISOString().slice(0, 10) : 'unknown'
const clamp = (value: unknown, fallback: number, max: number) => {
    const number = Math.floor(Number(value))
    return Number.isFinite(number) && number > 0 ? Math.min(number, max) : fallback
}
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

/** Lower-case extension without the dot; '' when there is none */
export function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.')
    return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

/**
 * Find the node a model means. Models are sloppy with paths: wrong slashes, different case,
 * a trailing separator, or a path relative to the scanned folder. All of those are understood.
 */
export function resolveNode(env: ToolEnvironment, input: unknown): TreeNode | null {
    const wanted = text(input).replace(/^["'`]+|["'`]+$/g, '')
    if (!wanted || wanted === '.' || wanted === env.separator) return env.root

    const normalise = (value: string) => {
        const unified = value.replace(/[\\/]+/g, '/').toLowerCase()
        return unified.length > 1 ? unified.replace(/\/$/, '') : unified
    }
    const rootKey = normalise(env.root.path)
    let key = normalise(wanted)
    if (key === rootKey) return env.root
    // Relative to the scanned folder
    if (!key.startsWith(rootKey + '/') && !(rootKey.endsWith('/') && key.startsWith(rootKey))) {
        key = normalise(`${env.root.path}/${wanted.replace(/^[\\/]+/, '')}`)
    }
    const rest = key.slice(rootKey.length).split('/').filter(Boolean)

    let node = env.root
    for (const part of rest) {
        const next: TreeNode | undefined = node.children?.find(child => child.name.toLowerCase() === part && !child.aggregate)
        if (!next) return null
        node = next
    }
    return node
}

function folderOrError(env: ToolEnvironment, input: unknown): TreeNode | string {
    const node = resolveNode(env, input)
    if (!node) return `There is no "${text(input)}" in the scan. Paths must lie inside ${env.root.path}. Use list_folder to see what exists.`
    if (node.type !== 'directory') return `"${node.path}" is a file, not a folder.`
    return node
}

/** Every real file below `folder` (placeholders for merged small files are passed to `onMerged`) */
function eachFile(folder: TreeNode, onFile: (file: TreeNode) => void, onMerged?: (placeholder: TreeNode) => void): void {
    const stack = [folder]
    while (stack.length) {
        const node = stack.pop()!
        for (const child of node.children || []) {
            if (child.children) stack.push(child)
            else if (child.aggregate) onMerged?.(child)
            else onFile(child)
        }
    }
}

/** Keeps the `limit` highest-ranked items seen, without sorting everything */
function topBy<T>(limit: number, rank: (item: T) => number) {
    let kept: T[] = []
    let threshold = -Infinity
    return {
        offer(item: T) {
            const value = rank(item)
            if (kept.length >= limit && value <= threshold) return
            kept.push(item)
            if (kept.length >= limit * 2) {
                kept.sort((a, b) => rank(b) - rank(a))
                kept.length = limit
                threshold = rank(kept[limit - 1])
            }
        },
        result: () => kept.sort((a, b) => rank(b) - rank(a)).slice(0, limit),
    }
}

function describe(env: ToolEnvironment, node: TreeNode): string {
    const parts = [node.path + (node.type === 'directory' ? env.separator : ''), formatBytes(node.size)]
    if (node.type === 'directory') parts.push(`${node.fileCount ?? 0} files`)
    if (node.modifiedAt) parts.push(`modified ${day(node.modifiedAt)}`)
    const score = env.analyses.get(node.path)
    if (score) parts.push(`importance ${score.importance}/100 (${score.category})`)
    const risk = node.aggregate ? null : riskOf(node)
    if (risk) parts.push(`caution: ${risk.note}`)
    return parts.join(' | ')
}

// ---------------------------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------------------------

function listFolder(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const limit = clamp(args.limit, 30, 80)
    const children = folder.children || []
    if (!children.length) return `${folder.path} is empty.`

    const lines = [`${folder.path} — ${formatBytes(folder.size)} in ${folder.fileCount ?? 0} files. ${children.length} entries, largest first:`]
    for (const child of children.slice(0, limit)) {
        lines.push(child.aggregate
            ? `- (${child.aggregate} smaller files, not listed individually) | ${formatBytes(child.size)}`
            : `- ${describe(env, child)}`)
    }
    if (children.length > limit) {
        const rest = children.slice(limit)
        lines.push(`…and ${rest.length} more entries totalling ${formatBytes(rest.reduce((sum, c) => sum + c.size, 0))}.`)
    }
    return lines.join('\n')
}

function largestFiles(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const top = topBy<TreeNode>(clamp(args.limit, 20, 50), file => file.size)
    eachFile(folder, file => top.offer(file))
    const files = top.result()
    if (!files.length) return `There are no files below ${folder.path}.`
    return [`Largest files below ${folder.path}:`, ...files.map(file => `- ${describe(env, file)}`)].join('\n')
}

function findItems(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const needle = text(args.name_contains).toLowerCase()
    const extension = text(args.extension).replace(/^\./, '').toLowerCase()
    const kind = extension ? 'file' : (text(args.kind) || 'any')
    const minimum = Math.max(0, Number(args.min_size_mb) || 0) * 1024 * 1024
    if (!needle && !extension && !minimum) return 'Give at least one of name_contains, extension or min_size_mb.'

    const top = topBy<TreeNode>(clamp(args.limit, 25, 60), node => node.size)
    let matches = 0
    let bytes = 0
    const stack = [folder]
    while (stack.length) {
        const node = stack.pop()!
        for (const child of node.children || []) {
            if (child.aggregate) continue
            const isFolder = !!child.children
            const fits = (kind === 'any' || (kind === 'folder') === isFolder)
                && child.size >= minimum
                && (!needle || child.name.toLowerCase().includes(needle))
                && (!extension || extensionOf(child.name) === extension)
            if (fits) {
                matches++
                bytes += child.size
                top.offer(child)
                // What is inside a matching folder is already counted with it
                if (isFolder) continue
            }
            if (isFolder) stack.push(child)
        }
    }
    if (!matches) return `Nothing below ${folder.path} matches.`
    const shown = top.result()
    return [
        `${matches} matches below ${folder.path}, ${formatBytes(bytes)} in total.${matches > shown.length ? ` The ${shown.length} largest:` : ''}`,
        ...shown.map(node => `- ${describe(env, node)}`),
    ].join('\n')
}

function fileTypes(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const groups = new Map<string, { bytes: number, count: number }>()
    const add = (key: string, bytes: number, count: number) => {
        const group = groups.get(key)
        if (group) { group.bytes += bytes; group.count += count } else groups.set(key, { bytes, count })
    }
    eachFile(folder,
        file => add(extensionOf(file.name) || '(no extension)', file.size, 1),
        merged => add('(small files not listed individually)', merged.size, merged.aggregate || 0))

    const sorted = [...groups.entries()].sort((a, b) => b[1].bytes - a[1].bytes)
    if (!sorted.length) return `There are no files below ${folder.path}.`
    const shown = sorted.slice(0, 25)
    const lines = [`File types below ${folder.path} (${formatBytes(folder.size)} in total), by space used:`]
    for (const [extension, group] of shown) {
        const share = folder.size ? ` (${((group.bytes / folder.size) * 100).toFixed(1)}%)` : ''
        lines.push(`- ${extension.startsWith('(') ? extension : '.' + extension} | ${formatBytes(group.bytes)}${share} | ${group.count} files`)
    }
    if (sorted.length > shown.length) {
        lines.push(`…and ${sorted.length - shown.length} more types totalling ${formatBytes(sorted.slice(25).reduce((sum, [, g]) => sum + g.bytes, 0))}.`)
    }
    return lines.join('\n')
}

function oldFiles(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const days = clamp(args.older_than_days, 365, 36500)
    const cutoff = env.now - days * 24 * 60 * 60 * 1000
    const top = topBy<TreeNode>(clamp(args.limit, 20, 50), file => file.size)
    let count = 0
    let bytes = 0
    eachFile(folder, file => {
        if (!file.modifiedAt || file.modifiedAt >= cutoff) return
        count++
        bytes += file.size
        top.offer(file)
    })
    if (!count) return `No files below ${folder.path} are older than ${days} days.`
    const shown = top.result()
    return [
        `${count} files below ${folder.path} were last modified more than ${days} days ago, ${formatBytes(bytes)} in total. The ${shown.length} largest:`,
        ...shown.map(file => `- ${describe(env, file)}`),
    ].join('\n')
}

function possibleDuplicates(env: ToolEnvironment, args: Record<string, unknown>): string {
    const folder = folderOrError(env, args.path)
    if (typeof folder === 'string') return folder
    const requested = Number(args.min_size_mb)
    const minimum = (Number.isFinite(requested) && requested > 0 ? requested : 1) * 1024 * 1024
    const groups = new Map<string, TreeNode[]>()
    eachFile(folder, file => {
        if (file.size < minimum) return
        const key = `${file.size}/${file.name.toLowerCase()}`
        const group = groups.get(key)
        if (group) group.push(file)
        else groups.set(key, [file])
    })
    const repeated = [...groups.values()].filter(group => group.length > 1)
    if (!repeated.length) return `No files of at least ${formatBytes(minimum)} below ${folder.path} share both name and size.`

    const wasted = (group: TreeNode[]) => group[0].size * (group.length - 1)
    repeated.sort((a, b) => wasted(b) - wasted(a))
    const total = repeated.reduce((sum, group) => sum + wasted(group), 0)
    const lines = [
        `${repeated.length} groups of files with the same name and size below ${folder.path}. Removing all but one copy of each would free about ${formatBytes(total)}.`,
        'Same name and size nearly always means identical content, but this was not verified byte by byte.',
    ]
    for (const group of repeated.slice(0, 15)) {
        lines.push(`- ${group[0].name} | ${formatBytes(group[0].size)} each | ${group.length} copies:`)
        for (const file of group.slice(0, 6)) lines.push(`    ${file.path}`)
        if (group.length > 6) lines.push(`    …and ${group.length - 6} more`)
    }
    if (repeated.length > 15) lines.push(`…and ${repeated.length - 15} more groups.`)
    return lines.join('\n')
}

async function readTextFile(env: ToolEnvironment, args: Record<string, unknown>): Promise<string> {
    const node = resolveNode(env, args.path)
    if (!node || node.aggregate) return `There is no "${text(args.path)}" in the scan.`
    if (node.type === 'directory') return `"${node.path}" is a folder. Use list_folder to see what is in it.`
    const content = await env.readText(node.path)
    if (content === null) return `${node.path} (${formatBytes(node.size)}) is not a text file or cannot be read.`
    if (!content) return `${node.path} is empty.`
    const excerpt = content.slice(0, 3000)
    return `Beginning of ${node.path} (${formatBytes(node.size)}):\n---\n${excerpt}\n---${content.length > excerpt.length ? '\n(cut off here)' : ''}`
}

// ---------------------------------------------------------------------------------------------
// Tools that act in the app
// ---------------------------------------------------------------------------------------------

const NO_APP = 'This cannot be done right now.'

function showItem(env: ToolEnvironment, args: Record<string, unknown>): string {
    if (!env.actions) return NO_APP
    const node = resolveNode(env, args.path)
    if (!node) return `There is no "${text(args.path)}" in the scan, so it cannot be shown. Use list_folder to find the right path.`
    env.actions.show(node)
    return node.type === 'directory'
        ? `Done. The app now shows the folder ${node.path} (${formatBytes(node.size)}): it is the centre of the chart and its contents are listed on the right.`
        : `Done. The file ${node.path} (${formatBytes(node.size)}) is now selected and its details are shown on the right.`
}

async function openInFileManager(env: ToolEnvironment, args: Record<string, unknown>): Promise<string> {
    if (!env.actions) return NO_APP
    const node = resolveNode(env, args.path)
    if (!node) return `There is no "${text(args.path)}" in the scan.`
    await env.actions.reveal(node)
    return `Done. The file manager was opened with ${node.path} highlighted.`
}

/** Models send lists in many shapes: an array, one string, or a string holding a JSON array */
function pathList(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(text).filter(Boolean)
    const single = text(value)
    if (!single) return []
    if (single.startsWith('[')) {
        try {
            const parsed = JSON.parse(single)
            if (Array.isArray(parsed)) return parsed.map(text).filter(Boolean)
        } catch { /* a path that happens to start with a bracket */ }
    }
    return [single]
}

async function moveToRecycleBin(env: ToolEnvironment, args: Record<string, unknown>): Promise<string> {
    if (!env.actions) return NO_APP
    const wanted = pathList(args.paths ?? args.path)
    if (!wanted.length) return 'Give the full paths of the items to delete in "paths".'
    if (wanted.length > 50) return 'That is more than 50 items at once. Delete a folder as a whole, or ask in smaller batches.'

    const nodes: TreeNode[] = []
    const problems: string[] = []
    for (const path of wanted) {
        const node = resolveNode(env, path)
        if (!node) problems.push(`"${path}" is not in the scan`)
        else if (node === env.root) problems.push(`${node.path} is the scanned folder itself and cannot be deleted from here`)
        else if (!nodes.includes(node)) nodes.push(node)
    }

    // Some things are not the expert's to delete, whatever the conversation led to
    const refused: string[] = []
    const allowed = nodes.filter(node => {
        const risk = riskOf(node)
        if (risk?.level !== 'never' && risk?.level !== 'piece') return true
        refused.push(`- ${node.path}: ${risk.note}`)
        return false
    })
    const refusal = refused.length
        ? `\nRefused, not deleted, and not to be offered for deletion again:\n${refused.join('\n')}\nTell the user plainly that these were left alone and why. If they still want one gone, they can delete it themselves in the app.`
        : ''
    if (!allowed.length && refused.length) return `Nothing was deleted and the user was not asked.${refusal}`
    nodes.length = 0
    nodes.push(...allowed)
    if (!nodes.length) return `Nothing was deleted: ${problems.join('; ')}.`

    const outcome = await env.actions.trash(nodes)
    const notes = problems.length ? ` Not found: ${problems.join('; ')}.` : ''
    if (outcome.cancelled) return `The user was shown the list and chose not to delete. Nothing was changed.${notes}${refusal}`
    const lines: string[] = []
    if (outcome.trashed.length) {
        lines.push(`The user confirmed. ${outcome.trashed.length} ${outcome.trashed.length === 1 ? 'item was' : 'items were'} moved to the Recycle Bin, freeing ${formatBytes(outcome.freedBytes)} from the scan (the space on disk comes back when the Recycle Bin is emptied; until then everything can be restored):`)
        for (const path of outcome.trashed) lines.push(`- ${path}`)
    }
    if (outcome.failed.length) {
        lines.push('Could not be deleted:')
        for (const failure of outcome.failed) lines.push(`- ${failure.path}: ${failure.message}`)
    }
    return (lines.join('\n') || 'Nothing was deleted.') + notes + refusal
}

async function openRecycleBin(env: ToolEnvironment): Promise<string> {
    if (!env.actions?.openRecycleBin) return NO_APP
    return await env.actions.openRecycleBin()
        ? 'Done. The Recycle Bin window is open. Emptying it is up to the user: they choose "Empty Recycle Bin" there. Nothing was emptied.'
        : 'The Recycle Bin window could not be opened. The user can open it from the desktop or the file manager.'
}

function colorChart(env: ToolEnvironment, args: Record<string, unknown>): string {
    if (!env.actions) return NO_APP
    const mode = text(args.by) === 'importance' ? 'importance' : 'folder'
    return env.actions.colorBy(mode)
        ? `Done. The chart is now coloured by ${mode}.`
        : 'There are no importance scores yet. The user gets them by selecting a folder and pressing "Analyze with AI".'
}

/** Run a tool the model asked for. Never throws: problems are reported back to the model as text. */
export async function runExpertTool(env: ToolEnvironment, name: string, args: Record<string, unknown>): Promise<string> {
    try {
        switch (name) {
            case 'list_folder': return listFolder(env, args)
            case 'largest_files': return largestFiles(env, args)
            case 'find_items': return findItems(env, args)
            case 'file_types': return fileTypes(env, args)
            case 'old_files': return oldFiles(env, args)
            case 'possible_duplicates': return possibleDuplicates(env, args)
            case 'read_text_file': return await readTextFile(env, args)
            case 'show_item': return showItem(env, args)
            case 'open_in_file_manager': return await openInFileManager(env, args)
            case 'move_to_recycle_bin': return await moveToRecycleBin(env, args)
            case 'open_recycle_bin': return await openRecycleBin(env)
            case 'color_chart': return colorChart(env, args)
            default: return `There is no tool called "${name}".`
        }
    } catch (error) {
        return `The tool failed: ${error instanceof Error ? error.message : String(error)}`
    }
}

/** What the model is told about the scan before the conversation starts */
export function describeScan(input: {
    env: ToolEnvironment
    platform: string
    skipped: number
    folders: number
    viewRoot: TreeNode
    selected: TreeNode | null
}): string {
    const { env, viewRoot, selected } = input
    const { root } = env
    const system = input.platform === 'win32' ? 'Windows' : input.platform === 'darwin' ? 'macOS' : 'Linux'
    const lines = [
        `Today is ${day(env.now)}. The computer runs ${system}.`,
        `Scanned folder: ${root.path} — ${formatBytes(root.size)} in ${root.fileCount ?? 0} files and ${input.folders} folders.`
        + (input.skipped ? ` ${input.skipped} folders could not be read (no permission) and are not counted.` : ''),
    ]
    if (viewRoot !== root) lines.push(`The user is currently looking inside: ${viewRoot.path} (${formatBytes(viewRoot.size)}).`)
    if (selected && !selected.aggregate) lines.push(`The user has selected: ${describe(env, selected)}. "This" or "it" in a question most likely means this item.`)
    lines.push('', listFolder(env, { path: root.path, limit: 25 }))
    if (viewRoot !== root) lines.push('', listFolder(env, { path: viewRoot.path, limit: 20 }))
    return lines.join('\n')
}

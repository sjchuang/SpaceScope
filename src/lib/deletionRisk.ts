// What deleting one item would break, judged from where it lies and what kind of file it is.
// Size says nothing about this: the biggest files on a disk are often the ones that matter most.
// The expert is told these notes with every item it sees and cannot delete against the first two;
// the confirmation shows them to the user, who has the last word.

export type RiskLevel =
    /** Deleting it damages something that keeps working only as a whole */
    | 'never'
    /** One piece of a folder that only makes sense complete: all of it can go, or none */
    | 'piece'
    /** Possibly the user's own work, or data that cannot be made again */
    | 'ask'
    /** Made by a program and made again when needed */
    | 'regenerable'

export interface DeletionRisk {
    level: RiskLevel
    kind: 'git' | 'system' | 'dependencies' | 'model' | 'data' | 'cache' | 'work'
    /** For the model, in English */
    note: string
    /** The folder to delete instead, for a piece */
    unit?: string
}

// Folders of dependencies: installed by a tool, reinstalled by it, broken by removing parts
const DEPENDENCY_FOLDERS = new Set(['node_modules', '.venv', 'venv', '.tox', '__pypackages__', '.conda'])
const CACHE_FOLDERS = new Set([
    '.cache', 'cache', 'caches', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.gradle', '.nuget',
    'deriveddata', 'deriveddatacache', 'code cache', 'gpucache', 'shadercache', 'crashdumps',
])
const SCRATCH_FOLDERS = new Set(['temp', 'tmp', 'intermediate'])
const SYSTEM_FOLDERS = new Set(['windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information'])
const UNIX_SYSTEM_FOLDERS = new Set(['system', 'usr', 'bin', 'sbin', 'etc', 'lib', 'boot', 'library'])
const MODEL_EXTENSIONS = new Set(['ckpt', 'pth', 'pt', 'safetensors', 'gguf', 'onnx', 'h5', 'pb', 'tflite', 'weights'])
const DATA_EXTENSIONS = new Set(['kdbx', 'pst', 'ost', 'vhdx', 'vhd', 'vmdk', 'vdi', 'qcow2', 'wallet', 'keystore', 'pfx', 'p12', 'mdf', 'bak'])

// Files that mark the folder they lie in as a project somebody works on
const PROJECT_FILES = new Set(['package.json', 'pyproject.toml', 'requirements.txt', 'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'cmakelists.txt', 'makefile', 'gemfile', 'composer.json'])
const PROJECT_EXTENSIONS = new Set(['uproject', 'sln', 'csproj', 'vcxproj', 'xcodeproj', 'unity', 'blend', 'psd', 'aep', 'prproj', 'ipynb'])

function extension(name: string): string {
    const dot = name.lastIndexOf('.')
    return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

export function deletionRisk(path: string, isDirectory: boolean): DeletionRisk | null {
    const separator = path.includes('\\') ? '\\' : '/'
    const parts = path.split(/[\\/]+/).filter(Boolean)
    if (!parts.length) return null
    const lower = parts.map(part => part.toLowerCase())
    const last = lower.length - 1
    const upTo = (index: number) => (path.startsWith('/') ? '/' : '') + parts.slice(0, index + 1).join(separator)

    const git = lower.indexOf('.git')
    if (git >= 0) {
        return {
            level: 'never', kind: 'git',
            note: `never delete: Git's own data for the repository ${upTo(Math.max(git - 1, 0))}; removing it damages the repository and its history`,
        }
    }

    const drive = /^[a-z]:$/.test(lower[0])
    if ((drive && SYSTEM_FOLDERS.has(lower[1])) || (!drive && path.startsWith('/') && UNIX_SYSTEM_FOLDERS.has(lower[0]) && !(lower[0] === 'library' && last === 0))) {
        return { level: 'never', kind: 'system', note: 'never delete: belongs to the operating system or an installed program' }
    }

    const dependency = lower.findIndex(part => DEPENDENCY_FOLDERS.has(part))
    if (dependency >= 0 && dependency < last) {
        const unit = upTo(dependency)
        return {
            level: 'piece', kind: 'dependencies', unit,
            note: `not on its own: one piece of the dependency folder ${unit}; removing single files breaks it. Only that whole folder can go (it is reinstalled with the project's package manager)`,
        }
    }
    if (dependency === last && isDirectory) {
        return { level: 'regenerable', kind: 'dependencies', note: 'installed dependencies: can be reinstalled, the project does not run until they are' }
    }

    const cache = { level: 'regenerable', kind: 'cache', note: 'cache: made again or downloaded again when needed, which can take a while' } as const
    const within = (names: Set<string>) => lower.some((part, index) => names.has(part) && (index < last || isDirectory))
    if (within(CACHE_FOLDERS)) return cache

    if (!isDirectory) {
        const kind = extension(lower[last])
        if (MODEL_EXTENSIONS.has(kind)) {
            return { level: 'ask', kind: 'model', note: 'model weights or a training checkpoint: may be the result of the user\'s own training and impossible to make again. Ask before suggesting to delete' }
        }
        if (DATA_EXTENSIONS.has(kind)) {
            return { level: 'ask', kind: 'data', note: 'holds data that cannot be made again (a vault, mailbox, virtual disk, key or backup). Ask before suggesting to delete' }
        }
    }
    // People do park real work in a folder called "tmp": only now, with nothing pointing that way, is it a cache
    return within(SCRATCH_FOLDERS) ? cache : null
}

/** As much of a scanned item as is needed to look inside it */
export interface RiskNode {
    name: string
    path: string
    type: 'file' | 'directory'
    size: number
    aggregate?: number
    children?: RiskNode[]
}

const contents = new WeakMap<RiskNode, DeletionRisk | null>()
const LOOK_AT_MOST = 20000

/**
 * A folder is judged by what is in it as well as by where it lies: a folder that holds a
 * repository or somebody's trained models is a place of work, whatever it is called.
 */
function contentsRisk(folder: RiskNode): DeletionRisk | null {
    if (contents.has(folder)) return contents.get(folder)!
    let repositories = 0, projects = 0, ownFiles = 0, ownBytes = 0, seen = 0
    const stack: RiskNode[] = [folder]
    while (stack.length && seen < LOOK_AT_MOST) {
        const node = stack.pop()!
        for (const child of node.children || []) {
            seen++
            if (child.aggregate) continue
            const name = child.name.toLowerCase()
            if (child.type === 'directory') {
                if (name === '.git') repositories++
                // What is inside these is theirs to manage, not the user's work
                else if (!DEPENDENCY_FOLDERS.has(name) && !CACHE_FOLDERS.has(name)) stack.push(child)
            } else if (PROJECT_FILES.has(name) || PROJECT_EXTENSIONS.has(extension(name))) {
                projects++
            } else if (MODEL_EXTENSIONS.has(extension(name)) || DATA_EXTENSIONS.has(extension(name))) {
                ownFiles++
                ownBytes += child.size
            }
        }
    }
    let risk: DeletionRisk | null = null
    if (repositories || projects || ownFiles) {
        const found = [
            repositories ? `${repositories} Git ${repositories === 1 ? 'repository' : 'repositories'} (source code with its history)` : '',
            projects ? `${projects} project ${projects === 1 ? 'file' : 'files'} (a project somebody works on, with its sources and assets)` : '',
            ownFiles ? `${ownFiles} model, checkpoint or data ${ownFiles === 1 ? 'file' : 'files'} (${Math.round(ownBytes / 1048576)} MB) that may be the user's own results` : '',
        ].filter(Boolean).join(', ')
        risk = { level: 'ask', kind: 'work', note: `a place of work, not a cache: contains ${found}. Never offer the folder as a whole; look inside and offer only the caches and dependencies in it` }
    }
    contents.set(folder, risk)
    return risk
}

/** What deleting this scanned item would break */
export function riskOf(node: RiskNode): DeletionRisk | null {
    const byPlace = deletionRisk(node.path, node.type === 'directory')
    if (node.type !== 'directory' || (byPlace && byPlace.level !== 'regenerable')) return byPlace
    // Inside a real cache or a dependency folder, whatever is there belongs to the tool that put it there
    if (node.path.toLowerCase().split(/[\\/]+/).some(part => CACHE_FOLDERS.has(part) || DEPENDENCY_FOLDERS.has(part))) return byPlace
    // Anywhere else, "tmp" included, a folder holding the user's own things is not a cache
    return contentsRisk(node) || byPlace
}

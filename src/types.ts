export interface TreeNode {
    name: string
    path: string
    size: number
    type: 'file' | 'directory'
    createdAt: number
    modifiedAt: number
    children?: TreeNode[]
    /** Folders: number of files below, at any depth */
    fileCount?: number
    /** Placeholder for many small files of one folder: how many files it stands for */
    aggregate?: number
}

export interface ScanProgress {
    files: number
    dirs: number
    bytes: number
    skipped: number
    currentPath: string
}

export interface ScanStats extends ScanProgress {
    durationMs: number
}

export type ScanResponse =
    | { ok: true, root: TreeNode, stats: ScanStats }
    | { ok: false, reason: 'cancelled' | 'not-found' | 'error', message?: string }

export interface Analysis {
    id: string
    path: string
    name: string
    size: number
    type: 'file' | 'directory'
    extension: string
    modifiedAt: number
    summary: string
    importance: number
    category: string
    analyzedAt: number
}

export interface GhostSettings {
    llmModel: string
    vlmModel: string
    analyzeImages: boolean
    importanceRules: string
}

export interface GhostProgress {
    current: number
    total: number
    currentFile: string
    phase: 'preparing' | 'looking' | 'judging'
}

export type GhostScanResponse =
    | { ok: true, results: Analysis[], failed: number, error: string, cancelled: boolean }
    | { ok: false, reason: 'ollama-not-running' | 'model-missing' | 'error', model?: string, message?: string }

export interface OllamaStatus {
    running: boolean
    installed: boolean
    version: string | null
    models: { name: string, size: number, vision: boolean }[]
}

export interface ExpertToolCall {
    name: string
    arguments: Record<string, unknown>
}

/** A message as the language model sees it */
export interface ExpertMessage {
    role: 'user' | 'assistant' | 'tool'
    content: string
    toolCalls?: ExpertToolCall[]
    toolName?: string
}

export type ExpertReply =
    | { ok: true, content: string, toolCalls: ExpertToolCall[], toolsUnsupported: boolean }
    | { ok: false, reason: 'ollama-not-running' | 'model-missing' | 'cancelled' | 'error', message?: string }

export interface UpdateInfo {
    currentVersion: string
    latestVersion: string | null
    hasUpdate: boolean
    /** True when the app can install the update itself; otherwise it can only show the download page */
    inApp: boolean
    stage: 'none' | 'downloading' | 'ready' | 'installing'
    /** 0-100 while downloading */
    percent: number
    error?: string
}

export type Language = 'en' | 'zh-TW'

export interface Preferences {
    language: 'auto' | Language
    ghostEnabled: boolean | null
}

export interface AppInfo {
    version: string
    platform: string
    locale: string
    preferences: Preferences
    places: { id: string, path: string }[]
    recentFolders: string[]
    lastFolder: string | null
}

export type PreviewResult =
    | { kind: 'text', text: string, truncated: boolean }
    | { kind: 'binary' | 'empty' | 'none' }

export interface TrashResult {
    trashed: string[]
    failed: { path: string, message: string }[]
}

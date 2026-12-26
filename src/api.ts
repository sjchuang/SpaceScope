import type {
    AppInfo, Preferences, UpdateInfo, ScanResponse, ScanProgress, PreviewResult, TrashResult,
    OllamaStatus, GhostSettings, Analysis, GhostScanResponse, GhostProgress, ExpertMessage, ExpertReply,
    PullProgress, ConversationSummary, Conversation,
} from './types'
import type { AttachmentData } from './lib/attachments'
import { unpackTree } from './lib/treeCodec'

declare global {
    interface Window {
        spacescope: {
            invoke: (channel: string, ...args: unknown[]) => Promise<any>
            on: (channel: string, listener: (payload: any) => void) => () => void
        }
    }
}

const invoke = (channel: string, ...args: unknown[]) => window.spacescope.invoke(channel, ...args)

/** Everything the interface can ask the main process to do */
export const api = {
    getInfo: (): Promise<AppInfo> => invoke('app:getInfo'),
    setPreferences: (changes: Partial<Preferences>): Promise<Preferences> => invoke('app:setPreferences', changes),
    checkUpdate: (): Promise<UpdateInfo> => invoke('app:checkUpdate'),
    installUpdate: (): Promise<boolean> => invoke('app:installUpdate'),
    onUpdateState: (listener: (update: UpdateInfo) => void) => window.spacescope.on('update:state', listener),
    openReleasePage: (): Promise<void> => invoke('app:openReleasePage'),
    copyText: (text: string): Promise<void> => invoke('app:copyText', text),

    pickFolder: (): Promise<string | null> => invoke('folder:pick'),
    resolveFolder: (path: string): Promise<string | null> => invoke('folder:resolve', path),
    recentFolders: (): Promise<string[]> => invoke('folder:recent'),
    forgetRecent: (path: string): Promise<string[]> => invoke('folder:forgetRecent', path),
    closeFolder: (): Promise<void> => invoke('folder:close'),

    /** `full` reads every folder again; otherwise folders unchanged since the last scan are reused */
    startScan: async (path: string, full = false): Promise<ScanResponse> => {
        const response = await invoke('scan:start', path, { full })
        // The tree arrives packed (see treeCodec)
        return response.ok ? { ok: true, root: unpackTree(response.tree), stats: response.stats } : response
    },
    cancelScan: (): Promise<void> => invoke('scan:cancel'),
    onScanProgress: (listener: (progress: ScanProgress) => void) => window.spacescope.on('scan:progress', listener),

    open: (path: string): Promise<{ ok: boolean, message: string }> => invoke('fs:open', path),
    reveal: (path: string): Promise<void> => invoke('fs:reveal', path),
    preview: (path: string): Promise<PreviewResult> => invoke('fs:preview', path),
    trash: (paths: string[]): Promise<TrashResult> => invoke('fs:trash', paths),
    openRecycleBin: (): Promise<boolean> => invoke('fs:openRecycleBin'),

    ollamaStatus: (): Promise<OllamaStatus> => invoke('ollama:getStatus'),
    getGhostSettings: (): Promise<GhostSettings> => invoke('ghost:getSettings'),
    saveGhostSettings: (settings: Partial<GhostSettings>): Promise<GhostSettings> => invoke('ghost:saveSettings', settings),
    getAnalyses: (dirPath: string): Promise<Analysis[]> => invoke('ghost:getAnalyses', dirPath),
    startGhostScan: (dirPath: string, language: string): Promise<GhostScanResponse> => invoke('ghost:startScan', dirPath, language),
    cancelGhostScan: (): Promise<void> => invoke('ghost:cancelScan'),
    clearGhostCache: (): Promise<{ count: number }> => invoke('ghost:clearCache'),
    askExpert: (request: { messages: ExpertMessage[], tools: unknown[], context: string, language: string }): Promise<ExpertReply> => invoke('expert:ask', request),
    cancelExpert: (): Promise<void> => invoke('expert:cancel'),
    onExpertDelta: (listener: (delta: { text?: string, thinking?: boolean, restart?: boolean }) => void) => window.spacescope.on('expert:delta', listener),
    onGhostProgress: (listener: (progress: GhostProgress) => void) => window.spacescope.on('ghost:progress', listener),

    pullModel: (name: string): Promise<PullProgress> => invoke('ollama:pull', name),
    cancelPull: (name: string): Promise<void> => invoke('ollama:cancelPull', name),
    onPullProgress: (listener: (progress: PullProgress) => void) => window.spacescope.on('ollama:pullProgress', listener),

    listConversations: (): Promise<ConversationSummary[]> => invoke('chat:list'),
    loadConversation: (id: string): Promise<Conversation | null> => invoke('chat:load', id),
    saveConversation: (input: { id: string, title: string, folder: string, model: string, messageCount: number, data: string }): Promise<ConversationSummary | null> => invoke('chat:save', input),
    renameConversation: (id: string, title: string): Promise<boolean> => invoke('chat:rename', id, title),
    deleteConversation: (id: string): Promise<boolean> => invoke('chat:delete', id),
    clearConversations: (): Promise<number> => invoke('chat:clear'),
    pickFiles: (): Promise<string[]> => invoke('chat:pickFiles'),
    readAttachment: (path: string): Promise<AttachmentData> => invoke('chat:readAttachment', path),
    describeImage: (image: string): Promise<{ ok: boolean, model?: string, text?: string }> => invoke('chat:describeImage', image),
}

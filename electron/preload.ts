import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

// The renderer can only reach these channels. Everything else is refused here,
// before it gets anywhere near the main process.
const INVOKE_CHANNELS = new Set([
    'app:getInfo', 'app:setPreferences', 'app:checkUpdate', 'app:installUpdate', 'app:openReleasePage', 'app:copyText',
    'folder:pick', 'folder:resolve', 'folder:recent', 'folder:forgetRecent', 'folder:close',
    'scan:start', 'scan:cancel',
    'fs:open', 'fs:reveal', 'fs:preview', 'fs:trash', 'fs:openRecycleBin',
    'ollama:getStatus', 'ollama:pull', 'ollama:cancelPull',
    'ghost:getSettings', 'ghost:saveSettings', 'ghost:getAnalyses', 'ghost:startScan', 'ghost:cancelScan', 'ghost:clearCache',
    'expert:ask', 'expert:cancel',
    'chat:list', 'chat:load', 'chat:save', 'chat:rename', 'chat:delete', 'chat:clear',
    'chat:pickFiles', 'chat:readAttachment', 'chat:describeImage',
])

const EVENT_CHANNELS = new Set(['scan:progress', 'ghost:progress', 'update:state', 'expert:delta', 'ollama:pullProgress'])

contextBridge.exposeInMainWorld('spacescope', {
    invoke(channel: string, ...args: unknown[]) {
        if (!INVOKE_CHANNELS.has(channel)) return Promise.reject(new Error(`Unknown channel: ${channel}`))
        return ipcRenderer.invoke(channel, ...args)
    },
    /** Subscribe to an event from the main process. Returns a function that unsubscribes. */
    on(channel: string, listener: (payload: unknown) => void) {
        if (!EVENT_CHANNELS.has(channel)) throw new Error(`Unknown channel: ${channel}`)
        const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
        ipcRenderer.on(channel, wrapped)
        return () => { ipcRenderer.removeListener(channel, wrapped) }
    },
})

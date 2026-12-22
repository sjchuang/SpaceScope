// Updates from inside the app: a new version is downloaded in the background and installed
// when the user asks for it (or the next time the app quits).
//
// This works where the app was put in place by a package that can replace itself, which today
// is the Windows build. Everywhere else `supported` is false and the caller falls back to
// pointing at the download page.
import { app } from 'electron'
import { existsSync } from 'fs'
import path from 'path'
import type { AppUpdater } from 'electron-updater'

export type UpdateStage = 'none' | 'downloading' | 'ready' | 'installing'

export interface UpdateProgress {
    latestVersion: string | null
    stage: UpdateStage
    /** 0-100 while downloading */
    percent: number
    error?: string
}

export interface Updater {
    supported: boolean
    /** Look for a new version; a download starts on its own when there is one */
    check(): Promise<UpdateProgress>
    /** Install the downloaded version and start the app again */
    install(): boolean
}

type Listener = (progress: UpdateProgress) => void

/** Stands in for the real thing in automated tests: "finds" the given version and "downloads" it */
function createFakeUpdater(version: string, onChange: Listener): Updater {
    const state: UpdateProgress = { latestVersion: null, stage: 'none', percent: 0 }
    let started = false
    return {
        supported: true,
        async check() {
            state.latestVersion = version
            if (!started) {
                started = true
                state.stage = 'downloading'
                const tick = () => {
                    state.percent = Math.min(100, state.percent + 25)
                    if (state.percent >= 100) state.stage = 'ready'
                    onChange({ ...state })
                    if (state.stage !== 'ready') setTimeout(tick, 250)
                }
                setTimeout(tick, 250)
            }
            return { ...state }
        },
        install() {
            if (state.stage !== 'ready') return false
            state.stage = 'installing'
            onChange({ ...state })
            setTimeout(() => app.quit(), 300)
            return true
        },
    }
}

export function createUpdater(onChange: Listener, onError: (context: string, error: unknown) => void): Updater {
    if (process.env.SPACESCOPE_E2E_UPDATE) return createFakeUpdater(process.env.SPACESCOPE_E2E_UPDATE, onChange)

    const unsupported: Updater = {
        supported: false,
        check: async () => ({ latestVersion: null, stage: 'none', percent: 0 }),
        install: () => false,
    }
    // The packaged Windows build carries app-update.yml, which says where updates come from
    if (process.platform !== 'win32' || !app.isPackaged) return unsupported
    if (!existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return unsupported

    let autoUpdater: AppUpdater
    try {
        // Loaded here so that builds which cannot update never touch it
        autoUpdater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater
    } catch (e) {
        onError('updater', e)
        return unsupported
    }

    const state: UpdateProgress = { latestVersion: null, stage: 'none', percent: 0 }
    const publish = () => onChange({ ...state })

    autoUpdater.logger = null
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowDowngrade = false
    // Update the copy that is running, wherever it was installed or unpacked
    ;(autoUpdater as AppUpdater & { installDirectory?: string }).installDirectory = path.dirname(app.getPath('exe'))

    autoUpdater.on('update-available', (info) => {
        state.latestVersion = info.version
        state.stage = 'downloading'
        state.percent = 0
        state.error = undefined
        publish()
    })
    autoUpdater.on('update-not-available', (info) => {
        state.latestVersion = info.version
        state.stage = 'none'
        state.error = undefined
        publish()
    })
    autoUpdater.on('download-progress', (progress) => {
        state.stage = 'downloading'
        state.percent = Math.max(state.percent, Math.floor(progress.percent))
        publish()
    })
    autoUpdater.on('update-downloaded', (info) => {
        state.latestVersion = info.version
        state.stage = 'ready'
        state.percent = 100
        publish()
    })
    autoUpdater.on('error', (error) => {
        onError('updater', error)
        // A failed download can be retried with the next check
        if (state.stage !== 'ready') state.stage = 'none'
        state.error = error instanceof Error ? error.message.split('\n')[0] : String(error)
        publish()
    })

    let checking: Promise<UpdateProgress> | null = null
    return {
        supported: true,
        check() {
            // One download at a time; a version that is already waiting stays as it is
            if (state.stage !== 'none') return Promise.resolve({ ...state })
            checking ??= (async () => {
                state.error = undefined
                try {
                    await autoUpdater.checkForUpdates()
                } catch (e) {
                    state.error = e instanceof Error ? e.message.split('\n')[0] : String(e)
                } finally {
                    checking = null
                }
                return { ...state }
            })()
            return checking
        },
        install() {
            if (state.stage !== 'ready') return false
            state.stage = 'installing'
            publish()
            // Give the window a moment to say what is happening, then hand over to the installer
            setTimeout(() => {
                try {
                    autoUpdater.quitAndInstall(true, true)
                } catch (e) {
                    onError('updater', e)
                    state.stage = 'ready'
                    state.error = e instanceof Error ? e.message : String(e)
                    publish()
                }
            }, 400)
            return true
        },
    }
}

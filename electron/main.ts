import { app, BrowserWindow, ipcMain, shell, dialog, Menu, clipboard, screen, nativeImage } from 'electron'
import { execFile, spawn } from 'child_process'
import path from 'path'
import fs from 'fs/promises'
import { appendFileSync, mkdirSync, existsSync } from 'fs'
import { ScanCancelledError, type ScanNode, type DirectoryNode } from './scanner'
import { scanFolder } from './scanner-native'
import { packTree, unpackTree } from '../src/lib/treeCodec'
import { configureScanStore, loadScan, saveScan, forgetScan } from './scan-store'
import {
    configureDatabase, initDatabase, closeDatabase, getAppValue, setAppValue,
    getFileAnalysisByModifiedAt, upsertFileAnalysis, getAllAnalysesForDirectory, deleteAnalysesUnder,
    clearAllAnalyses, getSettings, saveSettings, type GhostSettings, type FileAnalysis,
    listConversations, getConversation, saveConversation, renameConversation, deleteConversation, clearConversations,
} from './database'
import {
    getFileCategory, quickAssess, judgeItem, describeImage, describeImageData, getOllamaStatus, pullModel,
    type ItemFacts, type OllamaStatus,
} from './ai-service'
import { readAttachment } from './attachments'
import { resolveModel } from '../src/lib/models'
import { askExpert, type ExpertRequest, type ExpertReply } from './expert'
import { createUpdater, type Updater, type UpdateProgress } from './updater'
import { isNewerVersion, isInsidePath, mapWithConcurrency, looksBinary } from './util'
// Bundled by esbuild, so the version is correct even when run as `electron dist-electron/main.js`
import { version as APP_VERSION } from '../package.json'

const GITHUB_REPO = 'sjchuang/SpaceScope'
const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`
const MAX_RECENT_FOLDERS = 8
/** Scans are kept on disk only where the next scan can make use of them */
// For tests on Windows: scan the way Linux and macOS do, with the JavaScript scanner and kept scans
const E2E_QUICK_SCAN = !!process.env.SPACESCOPE_E2E_QUICK_SCAN
const KEEPS_SCANS = process.platform !== 'win32' || E2E_QUICK_SCAN
const MAX_IMAGE_BYTES_FOR_VISION = 20 * 1024 * 1024

// Same data folder whether started from source or as a packaged app. Tests point it somewhere disposable.
app.setName('SpaceScope')
if (process.env.SPACESCOPE_USER_DATA) app.setPath('userData', process.env.SPACESCOPE_USER_DATA)

const DIST = path.join(__dirname, '../dist')

let win: BrowserWindow | null = null
let latestReleaseUrl = RELEASES_PAGE
let updater: Updater | null = null
/** Folder of the last completed scan. File operations are only allowed inside it. */
let scannedRoot: string | null = null
let activeScan: { cancelled: boolean } | null = null
let activeGhostScan: { cancelled: boolean } | null = null
let activeExpert: AbortController | null = null
const activePulls = new Map<string, AbortController>()
/** What Ollama had installed when it was last asked, so a question does not have to ask again */
let knownModels: { at: number, status: OllamaStatus } | null = null

async function ollamaStatus(maxAgeMs = 0): Promise<OllamaStatus> {
    if (knownModels && knownModels.status.running && Date.now() - knownModels.at < maxAgeMs) return knownModels.status
    const status = await getOllamaStatus()
    knownModels = { at: Date.now(), status }
    return status
}

/** A picture attached to a question, small enough for a vision model and for the conversation history */
function loadAttachedImage(filePath: string): { image: string, thumb: string } | null {
    const picture = nativeImage.createFromPath(filePath)
    if (picture.isEmpty()) return null
    const { width, height } = picture.getSize()
    const fit = (limit: number) => {
        const scale = Math.min(1, limit / Math.max(width, height))
        return scale < 1 ? picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : picture
    }
    return {
        image: fit(1280).toJPEG(82).toString('base64'),
        thumb: `data:image/jpeg;base64,${fit(96).toJPEG(70).toString('base64')}`,
    }
}

interface Preferences {
    language: 'auto' | 'en' | 'zh-TW'
    /** null until the user has made a choice: then it follows whether Ollama is available */
    ghostEnabled: boolean | null
}

const DEFAULT_PREFERENCES: Preferences = { language: 'auto', ghostEnabled: null }

// ---------------------------------------------------------------------------------------------
// Logging: problems in the field end up in <userData>/logs/main.log
// ---------------------------------------------------------------------------------------------

function logError(context: string, error: unknown): void {
    const message = error instanceof Error ? `${error.message}\n${error.stack}` : String(error)
    console.error(`[${context}]`, error)
    try {
        const dir = path.join(app.getPath('userData'), 'logs')
        mkdirSync(dir, { recursive: true })
        appendFileSync(path.join(dir, 'main.log'), `${new Date().toISOString()} [${context}] ${message}\n`)
    } catch { /* logging must never take the app down */ }
}

process.on('uncaughtException', (error) => logError('uncaughtException', error))
process.on('unhandledRejection', (error) => logError('unhandledRejection', error))

// ---------------------------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------------------------

interface WindowState { x?: number, y?: number, width: number, height: number, maximized: boolean }

function loadWindowState(): WindowState {
    const fallback: WindowState = { width: 1280, height: 820, maximized: false }
    // Tests ask for an exact size, to check the layout in a small window
    const forced = /^(\d+)x(\d+)$/.exec(process.env.SPACESCOPE_E2E_SIZE || '')
    if (forced) return { width: Number(forced[1]), height: Number(forced[2]), maximized: false }
    const saved = getAppValue<WindowState | null>('windowState', null)
    if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return fallback
    // Only restore a position that is still on a connected display
    if (saved.x !== undefined && saved.y !== undefined) {
        const area = screen.getDisplayMatching({ x: saved.x, y: saved.y, width: saved.width, height: saved.height }).workArea
        const visible = saved.x < area.x + area.width - 80 && saved.x + saved.width > area.x + 80
            && saved.y < area.y + area.height - 80 && saved.y >= area.y - 10
        if (!visible) return { ...fallback, maximized: saved.maximized }
    }
    return saved
}

function createWindow(): void {
    const state = loadWindowState()

    win = new BrowserWindow({
        x: state.x,
        y: state.y,
        width: state.width,
        height: state.height,
        minWidth: 940,
        minHeight: 600,
        show: false,
        title: 'SpaceScope',
        // macOS: inset traffic lights. Windows: hide the native title bar but keep
        // the minimize/maximize/close buttons as an overlay on our custom title bar.
        ...(process.platform === 'darwin'
            ? { titleBarStyle: 'hiddenInset' as const }
            : process.platform === 'win32'
                ? {
                    titleBarStyle: 'hidden' as const,
                    titleBarOverlay: { color: '#0b0f1a', symbolColor: '#94a3b8', height: 44 },
                }
                : {}),
        icon: path.join(__dirname, '../assets/icon.png'),
        backgroundColor: '#070a13',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
        },
    })

    // Show the window once there is something to see. 'ready-to-show' is the ideal moment but is
    // not emitted on every system, so the end of loading and a timer act as safety nets:
    // whatever happens, the window appears.
    const reveal = () => {
        if (!win || win.isDestroyed() || win.isVisible()) return
        if (state.maximized) win.maximize()
        win.show()
    }
    win.once('ready-to-show', reveal)
    win.webContents.once('did-finish-load', reveal)
    win.webContents.once('did-fail-load', reveal)
    setTimeout(reveal, 3000)

    win.on('close', () => {
        if (!win) return
        const bounds = win.getNormalBounds()
        setAppValue('windowState', { ...bounds, maximized: win.isMaximized() })
    })
    win.on('closed', () => { win = null })

    // The app is a single local page: never navigate away from it, never open child windows
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())

    if (!app.isPackaged) {
        win.webContents.on('before-input-event', (_event, input) => {
            if (input.type === 'keyDown' && input.key === 'F12') win?.webContents.toggleDevTools()
        })
    }

    win.loadFile(path.join(DIST, 'index.html'))
}

function send(channel: string, payload: unknown): void {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The fast native scanner, where this build has one (Windows) */
function scanHelperPath(): string | null {
    if (process.platform !== 'win32') return null
    const helper = app.isPackaged
        ? path.join(process.resourcesPath, 'spacescope-scan.exe')
        : path.join(__dirname, 'spacescope-scan.exe')
    return existsSync(helper) ? helper : null
}

async function isDirectory(target: string): Promise<boolean> {
    try {
        return (await fs.stat(target)).isDirectory()
    } catch {
        return false
    }
}

async function getRecentFolders(): Promise<string[]> {
    const recent = getAppValue<string[]>('recentFolders', []).filter(p => typeof p === 'string')
    const checks = await Promise.all(recent.map(isDirectory))
    return recent.filter((_, i) => checks[i])
}

function rememberFolder(folder: string): void {
    const recent = getAppValue<string[]>('recentFolders', []).filter(p => p !== folder)
    setAppValue('recentFolders', [folder, ...recent].slice(0, MAX_RECENT_FOLDERS))
}

/** Well-known folders and drives offered on the welcome screen */
async function getPlaces(): Promise<{ id: string, path: string }[]> {
    const places: { id: string, path: string }[] = []
    for (const id of ['home', 'desktop', 'documents', 'downloads', 'pictures'] as const) {
        try {
            const target = app.getPath(id)
            if (await isDirectory(target)) places.push({ id, path: target })
        } catch { /* not every platform has every folder */ }
    }
    if (process.platform === 'win32') {
        const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
        const present = await Promise.all(letters.map(l => isDirectory(`${l}:\\`)))
        letters.forEach((l, i) => { if (present[i]) places.push({ id: 'drive', path: `${l}:\\` }) })
    } else {
        places.push({ id: 'drive', path: '/' })
    }
    return places
}

/** Guard for every file operation the renderer asks for: only inside the folder that was scanned */
function assertInsideScannedRoot(target: unknown): string {
    if (typeof target !== 'string' || !scannedRoot || !isInsidePath(scannedRoot, target)) {
        throw new Error('Path is outside the scanned folder')
    }
    return target
}

/**
 * The tag of the newest release, or null when nothing has been published yet.
 * The releases page redirects to the newest tag; unlike GitHub's API, that has no hourly limit
 * per network address, so the check keeps working behind shared connections. The API is the fallback.
 */
async function fetchLatestTag(): Promise<string | null> {
    try {
        const response = await fetch(RELEASES_PAGE, {
            redirect: 'manual',
            headers: { 'User-Agent': 'SpaceScope' },
            signal: AbortSignal.timeout(10000),
        })
        const location = response.headers.get('location') || ''
        const match = /\/releases\/tag\/([^/?#]+)$/.exec(location)
        if (match) return decodeURIComponent(match[1])
        if (/\/releases\/?$/.test(location)) return null // No release published yet
    } catch { /* fall through to the API */ }

    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'SpaceScope' },
        signal: AbortSignal.timeout(10000),
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`GitHub API error: ${response.status}`)
    const release = await response.json() as { tag_name?: string }
    return release.tag_name || null
}

interface UpdateInfo {
    currentVersion: string
    latestVersion: string | null
    hasUpdate: boolean
    /** True when the app can install the update itself; otherwise it can only show the download page */
    inApp: boolean
    stage: UpdateProgress['stage']
    percent: number
    error?: string
}

function describeUpdate(progress: UpdateProgress): UpdateInfo {
    return {
        currentVersion: APP_VERSION,
        latestVersion: progress.latestVersion,
        hasUpdate: !!progress.latestVersion && isNewerVersion(progress.latestVersion, APP_VERSION),
        inApp: true,
        stage: progress.stage,
        percent: progress.percent,
        error: progress.error,
    }
}

async function checkForUpdate(): Promise<UpdateInfo> {
    if (updater?.supported) return describeUpdate(await updater.check())

    const info: UpdateInfo = { currentVersion: APP_VERSION, latestVersion: null, hasUpdate: false, inApp: false, stage: 'none', percent: 0 }
    try {
        const tag = await fetchLatestTag()
        if (!tag) return info
        info.latestVersion = tag.replace(/^v/i, '')
        info.hasUpdate = isNewerVersion(tag, APP_VERSION)
        // Only ever open a page of our own repository
        latestReleaseUrl = `https://github.com/${GITHUB_REPO}/releases/tag/${encodeURIComponent(tag)}`
    } catch (e) {
        info.error = e instanceof Error ? e.message : String(e)
    }
    return info
}

/** Is the Ollama program installed, even though its server may not be running? */
function isOllamaInstalled(): Promise<boolean> {
    return new Promise((resolve) => {
        execFile('ollama', ['--version'], { timeout: 5000, windowsHide: true }, (error) => resolve(!error))
    })
}

// ---------------------------------------------------------------------------------------------
// Ghost file analysis
// ---------------------------------------------------------------------------------------------

type GhostScanResult =
    | { ok: true, results: FileAnalysis[], failed: number, error: string, cancelled: boolean }
    | { ok: false, reason: 'ollama-not-running' | 'model-missing' | 'error', model?: string, message?: string }

async function readExcerpt(filePath: string, bytes = 4096): Promise<{ text: string, bytesRead: number, binary: boolean }> {
    const handle = await fs.open(filePath, 'r')
    try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0)
        const chunk = buffer.subarray(0, bytesRead)
        return { text: chunk.toString('utf-8'), bytesRead, binary: looksBinary(chunk) }
    } finally {
        await handle.close()
    }
}

async function runGhostScan(dirPath: string, language: 'English' | 'Traditional Chinese'): Promise<GhostScanResult> {
    const stored = getSettings()
    const status = await ollamaStatus()
    if (!status.running) return { ok: false, reason: 'ollama-not-running' }
    // A model the user did not choose is chosen here, among the installed ones
    const settings = {
        ...stored,
        llmModel: resolveModel(stored.llmModel, status.models, 'chat'),
        vlmModel: resolveModel(stored.vlmModel, status.models, 'vision'),
    }
    if (!status.models.some(m => m.name === settings.llmModel)) return { ok: false, reason: 'model-missing', model: settings.llmModel }
    const useVision = settings.analyzeImages && status.models.some(m => m.name === settings.vlmModel)

    if (activeGhostScan) activeGhostScan.cancelled = true
    const signal = { cancelled: false }
    activeGhostScan = signal

    const progress = (current: number, total: number, currentFile: string, phase: 'preparing' | 'looking' | 'judging') =>
        send('ghost:progress', { current, total, currentFile, phase })

    try {
        progress(0, 0, '', 'preparing')
        let root: DirectoryNode
        try {
            root = (await scanFolder(dirPath, { helperPath: scanHelperPath(), signal })).root
        } catch (e) {
            if (e instanceof ScanCancelledError) return { ok: true, results: [], failed: 0, error: '', cancelled: true }
            throw e
        }

        // Placeholders for merged small files are not real items
        const items = root.children.filter(c => !(c.type === 'file' && c.aggregate))
        const results: FileAnalysis[] = []
        const pending: ScanNode[] = []
        for (const item of items) {
            const cached = getFileAnalysisByModifiedAt(item.path, item.modifiedAt)
            if (cached) results.push(cached)
            else pending.push(item)
        }

        const total = items.length
        let done = results.length
        let failed = 0
        let firstError = ''
        const extensionOf = (item: ScanNode) => item.type === 'file' ? path.extname(item.name).toLowerCase() : ''

        // Phase 1: let the vision model look at the images. Done before any judging so that
        // Ollama does not have to swap the two models in and out of memory for every file.
        const imageDescriptions = new Map<string, string>()
        if (useVision) {
            const images = pending.filter(item => item.type === 'file'
                && getFileCategory(extensionOf(item)) === 'image'
                && !/\.(svg|ico)$/i.test(item.name)
                && item.size > 0 && item.size <= MAX_IMAGE_BYTES_FOR_VISION
                && !quickAssess(item.name, false).skip)
            let looked = 0
            await mapWithConcurrency(images, 2, async (item) => {
                if (signal.cancelled) return
                try {
                    imageDescriptions.set(item.path, await describeImage(item.path, settings.vlmModel))
                } catch (e) {
                    // The item is still judged afterwards, just without a description
                    logError('describeImage', e)
                }
                progress(++looked, images.length, item.name, 'looking')
            })
        }

        // Phase 2: judge every item with the file-importance skill
        progress(done, total, '', 'judging')
        await mapWithConcurrency(pending, 4, async (item) => {
            if (signal.cancelled) return
            const extension = extensionOf(item)
            let summary: string, importance: number, category: string

            const quick = quickAssess(item.name, item.type === 'directory', language)
            if (quick.skip) {
                summary = quick.summary!; importance = quick.score!; category = quick.category || 'unknown'
            } else {
                try {
                    const facts: ItemFacts = {
                        name: item.name, kind: item.type, path: item.path, size: item.size,
                        createdAt: item.createdAt, modifiedAt: item.modifiedAt,
                    }
                    if (item.type === 'directory') {
                        facts.children = item.children.map(c => ({ name: c.name, type: c.type, size: c.size }))
                    } else {
                        facts.category = getFileCategory(extension)
                        if (facts.category === 'text') facts.contentExcerpt = (await readExcerpt(item.path)).text
                        else if (imageDescriptions.has(item.path)) facts.imageDescription = imageDescriptions.get(item.path)
                    }
                    const judgment = await judgeItem(facts, settings.importanceRules, settings.llmModel, language)
                    summary = judgment.summary; importance = judgment.score; category = judgment.category
                } catch (e) {
                    // A failed judgment is reported, not cached, so the next scan tries again
                    failed++
                    if (!firstError) firstError = e instanceof Error ? e.message : String(e)
                    progress(++done, total, item.name, 'judging')
                    return
                }
            }

            if (signal.cancelled) return
            results.push(upsertFileAnalysis({
                path: item.path, name: item.name, size: item.size, type: item.type,
                extension, modifiedAt: item.modifiedAt, summary, importance, category,
            }))
            progress(++done, total, item.name, 'judging')
        })

        return { ok: true, results, failed, error: firstError, cancelled: signal.cancelled }
    } catch (e) {
        logError('ghostScan', e)
        return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
    } finally {
        if (activeGhostScan === signal) activeGhostScan = null
    }
}

// ---------------------------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------------------------

function registerIpcHandlers(): void {
    ipcMain.handle('app:getInfo', async () => {
        const recent = await getRecentFolders()
        return {
            version: APP_VERSION,
            platform: process.platform,
            locale: app.getLocale(),
            preferences: { ...DEFAULT_PREFERENCES, ...getAppValue<Partial<Preferences>>('preferences', {}) },
            places: await getPlaces(),
            recentFolders: recent,
            // Reopened automatically on startup
            lastFolder: getAppValue<boolean>('folderOpen', true) ? recent[0] || null : null,
        }
    })

    ipcMain.handle('app:setPreferences', (_, changes: Partial<Preferences>) => {
        const current = { ...DEFAULT_PREFERENCES, ...getAppValue<Partial<Preferences>>('preferences', {}) }
        if (changes.language === 'auto' || changes.language === 'en' || changes.language === 'zh-TW') current.language = changes.language
        if (typeof changes.ghostEnabled === 'boolean') current.ghostEnabled = changes.ghostEnabled
        setAppValue('preferences', current)
        return current
    })

    ipcMain.handle('app:checkUpdate', () => checkForUpdate())
    ipcMain.handle('app:installUpdate', () => updater?.install() ?? false)
    ipcMain.handle('app:openReleasePage', () => shell.openExternal(latestReleaseUrl))
    ipcMain.handle('app:copyText', (_, text: string) => clipboard.writeText(String(text)))

    // Folders -------------------------------------------------------------------------------

    ipcMain.handle('folder:pick', async () => {
        // Lets automated tests choose a folder without the native dialog
        if (process.env.SPACESCOPE_E2E_PICK) return process.env.SPACESCOPE_E2E_PICK
        const result = win
            ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
            : await dialog.showOpenDialog({ properties: ['openDirectory'] })
        return result.canceled ? null : result.filePaths[0] || null
    })

    // A dropped file opens the folder that contains it
    ipcMain.handle('folder:resolve', async (_, target: string) => {
        if (typeof target !== 'string' || !target) return null
        try {
            const stats = await fs.stat(target)
            return stats.isDirectory() ? target : path.dirname(target)
        } catch {
            return null
        }
    })

    ipcMain.handle('folder:recent', () => getRecentFolders())

    ipcMain.handle('folder:forgetRecent', (_, folder: string) => {
        setAppValue('recentFolders', getAppValue<string[]>('recentFolders', []).filter(p => p !== folder))
        if (typeof folder === 'string') forgetScan(path.resolve(folder))
        return getRecentFolders()
    })

    // The welcome screen was opened on purpose: do not jump back into the last folder next time
    ipcMain.handle('folder:close', () => {
        scannedRoot = null
        setAppValue('folderOpen', false)
    })

    // Scanning ------------------------------------------------------------------------------

    ipcMain.handle('scan:start', async (_, target: string, options?: { full?: boolean }) => {
        if (activeScan) activeScan.cancelled = true
        const signal = { cancelled: false }
        activeScan = signal
        try {
            if (typeof target !== 'string' || !(await isDirectory(target))) {
                return { ok: false, reason: 'not-found' }
            }
            // What the last scan of this folder found lets this one skip the folders unchanged since
            // (not on Windows: the native scanner is as fast without it, see isReusable)
            const kept = options?.full || !KEEPS_SCANS ? null : await loadScan(path.resolve(target))
            const previous = kept && { root: unpackTree(kept.tree) as DirectoryNode, scannedAt: kept.scannedAt }
            const startedAt = Date.now()
            const result = await scanFolder(target, {
                helperPath: E2E_QUICK_SCAN ? null : scanHelperPath(),
                trustFileSystem: E2E_QUICK_SCAN,
                signal,
                previous,
                onProgress: (progress) => send('scan:progress', progress),
            })
            scannedRoot = result.root.path
            rememberFolder(result.root.path)
            setAppValue('folderOpen', true)
            // Packed: a tree of a million plain objects takes many seconds to cross to the window
            const tree = packTree(result.root, path.sep)
            // Kept from before the scan began: a change made while it ran is then looked at again next time
            if (KEEPS_SCANS) saveScan({ tree, stats: result.stats, scannedAt: startedAt }).catch(e => logError('scan:save', e))
            return { ok: true, tree, stats: result.stats }
        } catch (e) {
            if (e instanceof ScanCancelledError) return { ok: false, reason: 'cancelled' }
            logError('scan', e)
            return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
        } finally {
            if (activeScan === signal) activeScan = null
        }
    })

    ipcMain.handle('scan:cancel', () => {
        if (activeScan) activeScan.cancelled = true
    })

    // Files ---------------------------------------------------------------------------------

    ipcMain.handle('fs:open', async (_, target: string) => {
        const error = await shell.openPath(assertInsideScannedRoot(target))
        return { ok: !error, message: error }
    })

    ipcMain.handle('fs:reveal', (_, target: string) => {
        shell.showItemInFolder(assertInsideScannedRoot(target))
    })

    // Opening is all the app does with the Recycle Bin: emptying it cannot be undone and stays with the user
    ipcMain.handle('fs:openRecycleBin', async () => {
        try {
            if (process.env.SPACESCOPE_E2E_TRASH) return true
            if (process.platform === 'win32') {
                spawn('explorer.exe', ['shell:RecycleBinFolder'], { detached: true, stdio: 'ignore' }).unref()
                return true
            }
            if (process.platform === 'darwin') return !(await shell.openPath(path.join(app.getPath('home'), '.Trash')))
            await shell.openExternal('trash:///')
            return true
        } catch (e) {
            logError('fs:openRecycleBin', e)
            return false
        }
    })

    ipcMain.handle('fs:preview', async (_, target: string) => {
        try {
            const filePath = assertInsideScannedRoot(target)
            const stats = await fs.stat(filePath)
            if (!stats.isFile()) return { kind: 'none' }
            if (stats.size === 0) return { kind: 'empty' }
            const excerpt = await readExcerpt(filePath)
            if (excerpt.binary) return { kind: 'binary' }
            return { kind: 'text', text: excerpt.text.slice(0, 3000), truncated: stats.size > excerpt.bytesRead }
        } catch {
            return { kind: 'none' }
        }
    })

    ipcMain.handle('fs:trash', async (_, targets: string[]) => {
        const trashed: string[] = []
        const failed: { path: string, message: string }[] = []
        for (const target of Array.isArray(targets) ? targets : []) {
            try {
                const itemPath = assertInsideScannedRoot(target)
                // The scanned folder itself is never deleted from inside the app
                if (path.resolve(itemPath) === path.resolve(scannedRoot!)) throw new Error('Cannot delete the scanned folder itself')
                if (process.env.SPACESCOPE_E2E_TRASH) {
                    // Automated tests move items here instead of filling the real Recycle Bin
                    await fs.rename(itemPath, path.join(process.env.SPACESCOPE_E2E_TRASH, `${Date.now()}-${path.basename(itemPath)}`))
                } else {
                    await shell.trashItem(itemPath)
                }
                deleteAnalysesUnder(itemPath)
                trashed.push(target)
            } catch (e) {
                failed.push({ path: String(target), message: e instanceof Error ? e.message : String(e) })
            }
        }
        return { trashed, failed }
    })

    // Ollama and ghost files ----------------------------------------------------------------

    ipcMain.handle('ollama:getStatus', async () => {
        const status = await ollamaStatus()
        return { ...status, installed: status.running || await isOllamaInstalled() }
    })

    // Download one of the suggested models. Progress arrives as "ollama:pullProgress" events.
    ipcMain.handle('ollama:pull', async (_, name: string) => {
        if (typeof name !== 'string') return { name: String(name), status: '', percent: 0, done: true, error: 'Invalid model name' }
        activePulls.get(name)?.abort()
        const controller = new AbortController()
        activePulls.set(name, controller)
        try {
            const result = await pullModel(name, progress => send('ollama:pullProgress', progress), controller.signal)
            knownModels = null
            return result
        } finally {
            if (activePulls.get(name) === controller) activePulls.delete(name)
        }
    })

    ipcMain.handle('ollama:cancelPull', (_, name: string) => { activePulls.get(name)?.abort() })

    ipcMain.handle('ghost:getSettings', () => getSettings())

    ipcMain.handle('ghost:saveSettings', (_, settings: Partial<GhostSettings>) => {
        saveSettings(settings || {})
        return getSettings()
    })

    ipcMain.handle('ghost:getAnalyses', (_, dirPath: string) => {
        return typeof dirPath === 'string' ? getAllAnalysesForDirectory(dirPath) : []
    })

    ipcMain.handle('ghost:startScan', (_, dirPath: string, language: string) => {
        return runGhostScan(assertInsideScannedRoot(dirPath), language === 'Traditional Chinese' ? 'Traditional Chinese' : 'English')
    })

    ipcMain.handle('ghost:cancelScan', () => {
        if (activeGhostScan) activeGhostScan.cancelled = true
    })

    ipcMain.handle('ghost:clearCache', () => ({ count: clearAllAnalyses() }))

    // The data management expert ------------------------------------------------------------

    ipcMain.handle('expert:ask', async (_, request: Partial<ExpertRequest>): Promise<ExpertReply> => {
        activeExpert?.abort()
        const controller = new AbortController()
        activeExpert = controller
        try {
            let model = getSettings().llmModel
            if (!model) {
                const status = await ollamaStatus(60000)
                if (!status.running) return { ok: false, reason: 'ollama-not-running' }
                model = resolveModel('', status.models, 'chat')
            }
            if (!model) return { ok: false, reason: 'model-missing', message: '' }
            let context = typeof request.context === 'string' ? request.context : ''
            // How full the drive is matters for advice, and only this side can find out
            if (scannedRoot) {
                try {
                    const volume = await fs.statfs(scannedRoot)
                    const total = volume.blocks * volume.bsize
                    const free = volume.bavail * volume.bsize
                    const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
                    if (total > 0) context += `\nThe drive this folder is on has ${gb(free)} free of ${gb(total)} (${Math.round((1 - free / total) * 100)}% full).`
                } catch { /* not every file system reports this */ }
            }
            return await askExpert({
                model,
                messages: Array.isArray(request.messages) ? request.messages.slice(-40) : [],
                tools: Array.isArray(request.tools) ? request.tools : [],
                context,
                language: request.language === 'zh-TW' ? 'zh-TW' : 'en',
            }, {
                onText: (text) => send('expert:delta', { text }),
                onThinking: () => send('expert:delta', { thinking: true }),
                onRestart: () => send('expert:delta', { restart: true }),
            }, controller.signal)
        } finally {
            if (activeExpert === controller) activeExpert = null
        }
    })

    ipcMain.handle('expert:cancel', () => { activeExpert?.abort() })

    // Conversations with the expert are kept, so they can be read again and continued ----------

    ipcMain.handle('chat:list', () => listConversations())
    ipcMain.handle('chat:load', (_, id: string) => typeof id === 'string' ? getConversation(id) : null)
    ipcMain.handle('chat:save', (_, input: { id: string, title: string, folder: string, model: string, messageCount: number, data: string }) => {
        try {
            return saveConversation({
                id: String(input?.id), title: String(input?.title ?? ''), folder: String(input?.folder ?? ''),
                model: String(input?.model ?? ''), messageCount: Number(input?.messageCount) || 0, data: String(input?.data ?? ''),
            })
        } catch (e) {
            logError('chat:save', e)
            return null
        }
    })
    ipcMain.handle('chat:rename', (_, id: string, title: string) => typeof id === 'string' && typeof title === 'string' && renameConversation(id, title))
    ipcMain.handle('chat:delete', (_, id: string) => typeof id === 'string' && deleteConversation(id))
    ipcMain.handle('chat:clear', () => clearConversations())

    // Files attached to a question. They are read here and only ever handed to the window.
    ipcMain.handle('chat:pickFiles', async () => {
        // Lets automated tests attach files without the native dialog
        if (process.env.SPACESCOPE_E2E_ATTACH) return process.env.SPACESCOPE_E2E_ATTACH.split('|')
        const options = { properties: ['openFile' as const, 'multiSelections' as const] }
        const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        return result.canceled ? [] : result.filePaths
    })

    ipcMain.handle('chat:readAttachment', (_, target: string) => {
        if (typeof target !== 'string' || !path.isAbsolute(target)) return { name: String(target), path: '', size: 0, kind: 'unsupported', problem: 'unreadable' }
        return readAttachment(target, { locale: app.getLocale(), loadImage: loadAttachedImage })
    })

    // For chat models that cannot look at pictures: let an installed vision model describe one
    ipcMain.handle('chat:describeImage', async (_, image: string) => {
        if (typeof image !== 'string' || !image || image.length > 4 * 1024 * 1024) return { ok: false }
        try {
            const status = await ollamaStatus(60000)
            const model = resolveModel(getSettings().vlmModel, status.models, 'vision')
            if (!model || !status.models.some(m => m.name === model && m.vision)) return { ok: false }
            return { ok: true, model, text: await describeImageData(image, model) }
        } catch (e) {
            logError('chat:describeImage', e)
            return { ok: false }
        }
    })
}

// ---------------------------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
    app.quit()
} else {
    app.on('second-instance', () => {
        if (!win) return
        if (win.isMinimized()) win.restore()
        win.focus()
    })

    app.on('window-all-closed', () => {
        // On macOS apps stay active until the user quits explicitly with Cmd + Q
        if (process.platform !== 'darwin') app.quit()
    })

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })

    app.on('will-quit', () => {
        if (activeScan) activeScan.cancelled = true
        if (activeGhostScan) activeGhostScan.cancelled = true
        activeExpert?.abort()
        for (const pull of activePulls.values()) pull.abort()
        closeDatabase()
    })

    app.whenReady().then(() => {
        // Lets Windows group the taskbar button with the installed shortcut
        if (process.platform === 'win32') app.setAppUserModelId('com.sjchuang.spacescope')
        // The app has its own title bar and shortcuts; the default menu only matters on macOS
        if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

        try {
            configureDatabase(app.getPath('userData'))
            configureScanStore(app.getPath('userData'))
            initDatabase()
        } catch (e) {
            logError('database', e)
            dialog.showErrorBox('SpaceScope', `The settings database could not be opened.\n\n${e instanceof Error ? e.message : e}`)
            app.quit()
            return
        }

        updater = createUpdater(progress => send('update:state', describeUpdate(progress)), logError)
        registerIpcHandlers()
        createWindow()
    })
}

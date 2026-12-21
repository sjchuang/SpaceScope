import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { exec } from 'child_process'
import path from 'path'
import fs from 'fs/promises'
import { scanDirectory, FileNode, DirectoryNode } from './scanner'
import { initDatabase, getFileAnalysisByModifiedAt, upsertFileAnalysis, getSettings, saveSettings, getAllAnalysesForDirectory, getLastFolder, setLastFolder, type GhostSettings, type FileAnalysis } from './database'
import { getFileCategory, quickAssess, judgeItem, getOllamaStatus, type ItemFacts } from './ai-service'
// Bundled by esbuild, so the version is correct even when run as `electron dist-electron/main.js`
import { version as APP_VERSION } from '../package.json'

const GITHUB_REPO = 'sjchuang/SpaceScope'
const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`
let latestReleaseUrl = RELEASES_PAGE

export interface UpdateInfo {
    currentVersion: string
    latestVersion: string | null
    hasUpdate: boolean
    error?: string
}

// Compare dotted numeric versions ("v0.2.0" vs "0.1.0"); pre-release suffixes are ignored
function isNewerVersion(latest: string, current: string): boolean {
    const parse = (v: string) => v.replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0)
    const a = parse(latest), b = parse(current)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] || 0) - (b[i] || 0)
        if (diff !== 0) return diff > 0
    }
    return false
}

async function checkForUpdate(): Promise<UpdateInfo> {
    const info: UpdateInfo = { currentVersion: APP_VERSION, latestVersion: null, hasUpdate: false }
    try {
        const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
            headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'SpaceScope' },
            signal: AbortSignal.timeout(10000),
        })
        if (response.status === 404) return info // No release published yet
        if (!response.ok) throw new Error(`GitHub API error: ${response.status}`)
        const release = await response.json() as { tag_name?: string, html_url?: string }
        if (!release.tag_name) return info
        info.latestVersion = release.tag_name.replace(/^v/i, '')
        info.hasUpdate = isNewerVersion(release.tag_name, APP_VERSION)
        // Only ever open a page of our own repository
        if (release.html_url?.startsWith(`https://github.com/${GITHUB_REPO}/`)) latestReleaseUrl = release.html_url
    } catch (e) {
        info.error = e instanceof Error ? e.message : String(e)
    }
    return info
}

// The built directory structure
//
// ├─┬─ dist
// │ └── index.html
// │
// ├─┬─ dist-electron
// │ ├── main.js
// │ └── preload.js
//
process.env.DIST = path.join(__dirname, '../dist')
process.env.VITE_PUBLIC = app.isPackaged ? process.env.DIST : path.join(process.env.DIST, '../public')

let win: BrowserWindow | null
let ghostScanCancelled = false

// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']

function createWindow() {
    win = new BrowserWindow({
        width: 1200,
        height: 800,
        // macOS: inset traffic lights. Windows: hide the native title bar but keep
        // the minimize/maximize/close buttons as an overlay on our custom title bar.
        ...(process.platform === 'darwin'
            ? { titleBarStyle: 'hiddenInset' as const }
            : process.platform === 'win32'
                ? {
                    titleBarStyle: 'hidden' as const,
                    titleBarOverlay: { color: '#0a101d', symbolColor: '#94a3b8', height: 40 },
                }
                : {}),
        icon: path.join(__dirname, '../assets/icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
        },
        // visualEffectState: 'active',
        // vibrancy: 'under-window', // Glass effect on Mac
        // Transparent bg for glass effect on Mac; opaque elsewhere to avoid a white flash on load
        backgroundColor: process.platform === 'darwin' ? '#00000000' : '#030712',
    })

    // Test active push message to Renderer-process.
    win.webContents.on('did-finish-load', () => {
        win?.webContents.send('main-process-message', (new Date).toLocaleString())
    })

    if (VITE_DEV_SERVER_URL) {
        win.loadURL(VITE_DEV_SERVER_URL)
    } else {
        // win.loadFile('dist/index.html')
        win.loadFile(path.join(process.env.DIST, 'index.html'))
    }
}

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit()
    }
})

app.on('activate', () => {
    // On OS X it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
    }
})

app.whenReady().then(() => {
    // Lets Windows group the taskbar button with the installed shortcut
    if (process.platform === 'win32') app.setAppUserModelId('com.sjchuang.spacescope')

    ipcMain.handle('scan-directory', async (event, path) => {
        return await scanDirectory(path)
    })

    ipcMain.handle('dialog:openFile', async () => {
        const { dialog } = require('electron')
        const result = await dialog.showOpenDialog({
            properties: ['openDirectory']
        })
        if (result.canceled || !result.filePaths[0]) return null
        // Remember the folder so it can be reopened on the next launch
        setLastFolder(result.filePaths[0])
        return result.filePaths[0]
    })

    // Folder selected last time, or null if there is none or it no longer exists
    ipcMain.handle('app:getLastFolder', async () => {
        const lastFolder = getLastFolder()
        if (!lastFolder) return null
        try {
            return (await fs.stat(lastFolder)).isDirectory() ? lastFolder : null
        } catch {
            return null
        }
    })

    ipcMain.handle('shell:open', async (_, path) => {
        const { shell } = require('electron')
        await shell.openPath(path)
    })

    ipcMain.handle('shell:trash', async (_, path) => {
        const { shell } = require('electron')
        console.log('[Main] Moving to trash:', path)
        try {
            await shell.trashItem(path)
        } catch (e) {
            console.error('[Main] Trash error:', e)
            throw e
        }
    })

    ipcMain.handle('fs:readPreview', async (_, filePath) => {
        const fs = require('fs/promises')
        try {
            const content = await fs.readFile(filePath, { encoding: 'utf-8', flag: 'r' })
            return content.slice(0, 2048) // Limit to 2KB
        } catch (e) {
            return null
        }
    })

    ipcMain.handle('check-ollama', async () => {
        return new Promise((resolve) => {
            exec('ollama --version', (error) => {
                if (error) {
                    resolve(false)
                } else {
                    resolve(true)
                }
            })
        })
    })

    // Update check IPC Handlers

    ipcMain.handle('app:checkUpdate', async () => {
        return await checkForUpdate()
    })

    ipcMain.handle('app:openReleasePage', async () => {
        await shell.openExternal(latestReleaseUrl)
    })

    // Ollama version and installed models, for the model menus in Settings
    ipcMain.handle('ollama:getStatus', async () => {
        return await getOllamaStatus()
    })

    // Ghost File Detection IPC Handlers

    ipcMain.handle('ghost:getSettings', async () => {
        return getSettings()
    })

    ipcMain.handle('ghost:saveSettings', async (_, settings: Partial<GhostSettings>) => {
        saveSettings(settings)
        return getSettings()
    })

    ipcMain.handle('ghost:getAnalyses', async (_, dirPath: string) => {
        return getAllAnalysesForDirectory(dirPath)
    })

    ipcMain.handle('ghost:cancelScan', async () => {
        ghostScanCancelled = true
    })

    ipcMain.handle('ghost:clearCache', async () => {
        const { clearAllAnalyses } = require('./database')
        const count = clearAllAnalyses()
        return { success: true, count }
    })

    ipcMain.handle('ghost:clearDirectoryCache', async (_, dirPath: string) => {
        const { clearDirectoryAnalyses } = require('./database')
        const count = clearDirectoryAnalyses(dirPath)
        return { success: true, count }
    })

    ipcMain.handle('ghost:startScan', async (event, dirPath: string) => {
        ghostScanCancelled = false
        const settings = getSettings()

        // Only scan immediate children (non-recursive)
        console.log(`[Ghost Scan] Starting scan for directory: ${dirPath}`)
        const dirNode = await scanDirectory(dirPath) as DirectoryNode

        // Get only the immediate children (files and directories)
        const items = dirNode.children || []
        const totalItems = items.length
        console.log(`[Ghost Scan] Found ${totalItems} items to analyze (non-recursive)`)

        // Send initial progress
        win?.webContents.send('ghost:scanProgress', {
            current: 0,
            total: totalItems,
            currentFile: '',
            status: 'starting'
        })

        const results: FileAnalysis[] = []
        let completed = 0
        let failed = 0
        let firstError = ''

        // Read only the beginning of a text file, however large it is
        const readExcerpt = async (filePath: string): Promise<string> => {
            const handle = await fs.open(filePath, 'r')
            try {
                const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0)
                return buffer.subarray(0, bytesRead).toString('utf-8')
            } finally {
                await handle.close()
            }
        }

        // Analyze single item with real-time progress update
        const analyzeItem = async (item: FileNode | DirectoryNode, idx: number): Promise<FileAnalysis | null> => {
            if (ghostScanCancelled) return null
            const ext = item.type === 'file' ? path.extname(item.name).toLowerCase() : ''

            const existing = getFileAnalysisByModifiedAt(item.path, item.modifiedAt)
            if (existing) {
                completed++
                win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: `✓ ${item.name}`, status: 'analyzing' })
                return existing
            }

            let summary = '', importance = 50
            const qr = quickAssess(item.name, item.type === 'directory')

            if (qr.skip) {
                summary = qr.summary!; importance = qr.score!
            } else {
                try {
                    const facts: ItemFacts = {
                        name: item.name, kind: item.type, path: item.path, size: item.size,
                        createdAt: item.createdAt, modifiedAt: item.modifiedAt,
                    }
                    if (item.type === 'directory') {
                        facts.children = item.children.map(c => ({ name: c.name, type: c.type, size: c.size }))
                    } else {
                        facts.category = getFileCategory(ext)
                        if (facts.category === 'text') facts.contentExcerpt = await readExcerpt(item.path)
                    }
                    // Judged with the file-importance skill, using the model chosen in Settings
                    const judgment = await judgeItem(facts, settings.importanceRules, settings.llmModel)
                    summary = judgment.summary; importance = judgment.score
                } catch (e) {
                    // A failed judgment is reported, not cached, so the next scan tries again
                    failed++
                    if (!firstError) firstError = e instanceof Error ? e.message : String(e)
                    completed++
                    win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: `✗ ${item.name}`, status: 'analyzing' })
                    console.warn(`[${completed}/${totalItems}] ${item.name} failed:`, e)
                    return null
                }
            }

            completed++
            win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: `✓ ${item.name}`, status: 'analyzing' })
            console.log(`[${completed}/${totalItems}] ${item.name} (${importance})`)

            return upsertFileAnalysis({ path: item.path, name: item.name, size: item.size, type: item.type, extension: ext, modifiedAt: item.modifiedAt, summary, importance })
        }

        // Parallel: 8 at a time for max speed
        const BATCH = 8
        for (let i = 0; i < items.length; i += BATCH) {
            if (ghostScanCancelled) { win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: '', status: 'cancelled' }); return { success: false, reason: 'cancelled', results, failed, error: firstError } }
            const batch = await Promise.all(items.slice(i, i + BATCH).map((item, j) => analyzeItem(item, i + j + 1)))
            batch.forEach(r => r && results.push(r))
        }

        win?.webContents.send('ghost:scanProgress', { current: totalItems, total: totalItems, currentFile: '', status: 'completed' })
        return { success: true, results, failed, error: firstError }
    })

    // Initialize database on app ready
    initDatabase()

    createWindow()
})

import { app, BrowserWindow, ipcMain } from 'electron'
import { exec } from 'child_process'
import path from 'path'
import fs from 'fs/promises'
import { scanDirectory, FileNode, DirectoryNode } from './scanner'
import { initDatabase, getFileAnalysisByModifiedAt, upsertFileAnalysis, getSettings, saveSettings, getAllAnalysesForDirectory, type GhostSettings, type FileAnalysis } from './database'
import { analyzeTextFile, analyzeImage, analyzeVideo, scoreImportance, getFileCategory } from './ai-service'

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
        titleBarStyle: 'hiddenInset', // Mac style
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
        },
        // visualEffectState: 'active',
        // vibrancy: 'under-window', // Glass effect on Mac
        backgroundColor: '#00000000', // Transparent bg for glass effect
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
    ipcMain.handle('scan-directory', async (event, path) => {
        return await scanDirectory(path)
    })

    ipcMain.handle('dialog:openFile', async () => {
        const { dialog } = require('electron')
        const result = await dialog.showOpenDialog({
            properties: ['openDirectory']
        })
        return result.canceled ? null : result.filePaths[0]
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
        const { quickAssess, analyzeAndScore } = require('./ai-service')
        let completed = 0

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
                    // Use faster model: qwen2.5:3b for balance of speed and quality
                    const fastModel = 'qwen2.5:3b'
                    if (item.type === 'directory') {
                        const childNames = (item as DirectoryNode).children.map(c => c.name).slice(0, 10)
                        const r = await analyzeAndScore(item.name, 'dir', `Has: ${childNames.join(', ')}`, settings.importanceRules, fastModel)
                        summary = r.summary; importance = r.score
                    } else {
                        const cat = getFileCategory(ext)
                        if (cat === 'text') {
                            const content = await fs.readFile(item.path, { encoding: 'utf-8' })
                            const r = await analyzeAndScore(item.name, 'file', content.slice(0, 300), settings.importanceRules, fastModel)
                            summary = r.summary; importance = r.score
                        } else { summary = `${cat}: ${item.name}`; importance = cat === 'binary' ? 30 : 40 }
                    }
                } catch { summary = 'Failed' }
            }

            completed++
            win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: `✓ ${item.name}`, status: 'analyzing' })
            console.log(`[${completed}/${totalItems}] ${item.name} (${importance})`)

            return upsertFileAnalysis({ path: item.path, name: item.name, size: item.size, type: item.type, extension: ext, modifiedAt: item.modifiedAt, summary, importance })
        }

        // Parallel: 8 at a time for max speed
        const BATCH = 8
        for (let i = 0; i < items.length; i += BATCH) {
            if (ghostScanCancelled) { win?.webContents.send('ghost:scanProgress', { current: completed, total: totalItems, currentFile: '', status: 'cancelled' }); return { success: false, reason: 'cancelled', results } }
            const batch = await Promise.all(items.slice(i, i + BATCH).map((item, j) => analyzeItem(item, i + j + 1)))
            batch.forEach(r => r && results.push(r))
        }

        win?.webContents.send('ghost:scanProgress', { current: totalItems, total: totalItems, currentFile: '', status: 'completed' })
        return { success: true, results }
    })

    // Initialize database on app ready
    initDatabase()

    createWindow()
})

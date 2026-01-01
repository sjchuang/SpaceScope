import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'path'
import { scanDirectory } from './scanner'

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

    createWindow()
})

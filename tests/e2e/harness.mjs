// Shared helpers for the end-to-end tests: a throw-away folder to scan, and the real app
// started against a throw-away data folder so tests never touch the user's settings.
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `spacescope-${prefix}-`))
}

function write(file, sizeOrText) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof sizeOrText === 'number' ? Buffer.alloc(sizeOrText, 7) : sizeOrText)
}

/** A small folder tree with the shapes that matter: deep nesting, many small files, odd names, empties */
export function createFixture() {
    const root = makeTempDir('fixture')
    write(path.join(root, 'documents', 'report.md'), '# Quarterly report\n\nRevenue grew by 12%.\n')
    write(path.join(root, 'documents', 'notes.txt'), 'Remember to call the plumber.\n')
    write(path.join(root, 'documents', 'archive.bin'), 3 * 1024 * 1024)
    write(path.join(root, 'media', 'video.dat'), 5 * 1024 * 1024)
    fs.copyFileSync(path.join(PROJECT_ROOT, 'assets', 'icon.png'), path.join(root, 'media', 'picture.png'))
    for (let i = 0; i < 620; i++) write(path.join(root, 'cache', `entry-${String(i).padStart(4, '0')}.tmp`), 512 + i)
    write(path.join(root, 'nested', 'a', 'b', 'c', 'd', 'e', 'deep.dat'), 2 * 1024 * 1024)
    fs.mkdirSync(path.join(root, 'empty-folder'))
    write(path.join(root, '.hidden', 'secret.txt'), 1024 * 1024)
    write(path.join(root, 'odd name #1 & (copy) 100%.txt'), 'odd\n')
    write(path.join(root, '報告 文件.txt'), '中文檔名\n')
    write(path.join(root, 'delete-me.bin'), 1024 * 1024)
    write(path.join(root, 'delete-this-folder', 'inside.bin'), 512 * 1024)
    write(path.join(root, 'zero.txt'), '')
    return root
}

/**
 * Start the built app. `pick` is the folder the "Choose a folder" button returns
 * instead of opening the native dialog.
 */
export async function launchApp({ userData = makeTempDir('data'), pick, locale = 'en-US', env = {} } = {}) {
    // SPACESCOPE_E2E_EXE runs the same tests against a packaged build.
    const packaged = process.env.SPACESCOPE_E2E_EXE
    const app = await electron.launch({
        ...(packaged ? { executablePath: packaged } : {}),
        args: packaged ? [`--lang=${locale}`] : [PROJECT_ROOT, `--lang=${locale}`],
        cwd: PROJECT_ROOT,
        env: {
            ...process.env,
            SPACESCOPE_USER_DATA: userData,
            ...(pick ? { SPACESCOPE_E2E_PICK: pick } : {}),
            ...env,
        },
    })
    const page = await app.firstWindow()
    const problems = []
    page.on('pageerror', error => problems.push(`pageerror: ${error.message}`))
    page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
    await page.waitForSelector('[data-testid="welcome"], [data-testid="explore"], [data-testid="scanning"]')
    return { app, page, userData, problems }
}

/**
 * Quit the way a user does, by closing the window, and make sure the process really ends.
 * Returns how the app went down, so tests can assert on a clean exit.
 */
export async function closeApp(app, page) {
    const child = app.process()
    const exited = new Promise(resolve => {
        if (child.exitCode !== null) resolve('clean')
        child.once('exit', () => resolve('clean'))
    })
    await page.evaluate(() => window.close()).catch(() => { })
    const result = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve('hung'), 10000))])
    if (result === 'hung') child.kill()
    return result
}

export function removeDir(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* best effort */ }
}

// Builds the fast Windows scanner (native/scan-helper.cs) into dist-electron/spacescope-scan.exe.
// It uses the C# compiler that is part of every Windows installation, so no extra tools are needed.
// On other systems, or if the compiler is missing, nothing is built and the app scans with JavaScript.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'native', 'scan-helper.cs')
const target = path.join(root, 'dist-electron', 'spacescope-scan.exe')

if (process.platform !== 'win32') {
    console.log('build-native: not Windows, skipped')
    process.exit(0)
}

const windows = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
const compiler = ['Framework64', 'Framework']
    .map(folder => path.join(windows, 'Microsoft.NET', folder, 'v4.0.30319', 'csc.exe'))
    .find(candidate => fs.existsSync(candidate))

if (!compiler) {
    console.warn('build-native: csc.exe not found, the app will scan with JavaScript')
    process.exit(0)
}

if (fs.existsSync(target) && fs.statSync(target).mtimeMs > fs.statSync(source).mtimeMs) {
    console.log('build-native: up to date')
    process.exit(0)
}

fs.mkdirSync(path.dirname(target), { recursive: true })
execFileSync(compiler, ['/nologo', '/optimize+', '/platform:x64', `/out:${target}`, source], { stdio: 'inherit' })
console.log(`build-native: built ${path.relative(root, target)}`)

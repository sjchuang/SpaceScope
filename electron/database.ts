import Database from 'better-sqlite3'
import path from 'path'
import { app } from 'electron'
import { v4 as uuidv4 } from 'uuid'

// Database file location
const DB_PATH = path.join(app.getPath('userData'), 'spacescope.db')

let db: Database.Database | null = null

export interface FileAnalysis {
    id: string
    path: string
    name: string
    size: number
    type: 'file' | 'directory'
    extension: string
    modifiedAt: number
    summary: string
    importance: number // 0-100
    analyzedAt: number
}

export interface GhostSettings {
    llmModel: string
    vlmModel: string
    videoFrameCount: number
    importanceRules: string
}

const DEFAULT_SETTINGS: GhostSettings = {
    llmModel: 'gpt-oss:20b',
    vlmModel: 'devstral-small-2:24b',
    videoFrameCount: 10,
    importanceRules: `Rate the importance of this file from 0-100 based on:
- 0-20: Temporary files, cache, screenshots, auto-generated content
- 21-40: Duplicates, old backups, rarely accessed files
- 41-60: General documents, media that may be replaceable
- 61-80: Important work files, personal media, unique content
- 81-100: Critical files, irreplaceable data, active projects`
}

export function initDatabase(): Database.Database {
    if (db) return db

    db = new Database(DB_PATH)

    // Create tables
    db.exec(`
        CREATE TABLE IF NOT EXISTS file_analyses (
            id TEXT PRIMARY KEY,
            path TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            size INTEGER NOT NULL,
            type TEXT NOT NULL,
            extension TEXT,
            modifiedAt INTEGER NOT NULL,
            summary TEXT,
            importance INTEGER DEFAULT 50,
            analyzedAt INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_path ON file_analyses(path);
        CREATE INDEX IF NOT EXISTS idx_importance ON file_analyses(importance);

        CREATE TABLE IF NOT EXISTS ghost_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    `)

    // Initialize default settings if not exists
    const stmt = db.prepare('INSERT OR IGNORE INTO ghost_settings (key, value) VALUES (?, ?)')
    stmt.run('llmModel', DEFAULT_SETTINGS.llmModel)
    stmt.run('vlmModel', DEFAULT_SETTINGS.vlmModel)
    stmt.run('videoFrameCount', String(DEFAULT_SETTINGS.videoFrameCount))
    stmt.run('importanceRules', DEFAULT_SETTINGS.importanceRules)

    return db
}

export function getDatabase(): Database.Database {
    if (!db) {
        return initDatabase()
    }
    return db
}

// File Analysis CRUD

export function upsertFileAnalysis(analysis: Omit<FileAnalysis, 'id' | 'analyzedAt'>): FileAnalysis {
    const db = getDatabase()
    const now = Date.now()

    // Check if exists
    const existing = db.prepare('SELECT id FROM file_analyses WHERE path = ?').get(analysis.path) as { id: string } | undefined

    if (existing) {
        db.prepare(`
            UPDATE file_analyses SET
                name = ?, size = ?, type = ?, extension = ?,
                modifiedAt = ?, summary = ?, importance = ?, analyzedAt = ?
            WHERE path = ?
        `).run(
            analysis.name, analysis.size, analysis.type, analysis.extension,
            analysis.modifiedAt, analysis.summary, analysis.importance, now,
            analysis.path
        )
        return { ...analysis, id: existing.id, analyzedAt: now }
    } else {
        const id = uuidv4()
        db.prepare(`
            INSERT INTO file_analyses (id, path, name, size, type, extension, modifiedAt, summary, importance, analyzedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id, analysis.path, analysis.name, analysis.size, analysis.type,
            analysis.extension, analysis.modifiedAt, analysis.summary, analysis.importance, now
        )
        return { ...analysis, id, analyzedAt: now }
    }
}

export function getFileAnalysis(filePath: string): FileAnalysis | null {
    const db = getDatabase()
    const result = db.prepare('SELECT * FROM file_analyses WHERE path = ?').get(filePath) as FileAnalysis | undefined
    return result || null
}

export function getFileAnalysisByModifiedAt(filePath: string, modifiedAt: number): FileAnalysis | null {
    const db = getDatabase()
    const result = db.prepare('SELECT * FROM file_analyses WHERE path = ? AND modifiedAt = ?').get(filePath, modifiedAt) as FileAnalysis | undefined
    return result || null
}

export function getAllAnalysesForDirectory(dirPath: string): FileAnalysis[] {
    const db = getDatabase()
    // Get all analyses where path starts with the directory path
    const results = db.prepare('SELECT * FROM file_analyses WHERE path LIKE ?').all(`${dirPath}%`) as FileAnalysis[]
    return results
}

export function deleteAnalysis(filePath: string): void {
    const db = getDatabase()
    db.prepare('DELETE FROM file_analyses WHERE path = ?').run(filePath)
}

// Settings CRUD

export function getSettings(): GhostSettings {
    const db = getDatabase()
    const rows = db.prepare('SELECT key, value FROM ghost_settings').all() as { key: string, value: string }[]

    const settings: GhostSettings = { ...DEFAULT_SETTINGS }
    for (const row of rows) {
        if (row.key === 'llmModel') settings.llmModel = row.value
        else if (row.key === 'vlmModel') settings.vlmModel = row.value
        else if (row.key === 'videoFrameCount') settings.videoFrameCount = parseInt(row.value, 10)
        else if (row.key === 'importanceRules') settings.importanceRules = row.value
    }
    return settings
}

export function saveSettings(settings: Partial<GhostSettings>): void {
    const db = getDatabase()
    const stmt = db.prepare('INSERT OR REPLACE INTO ghost_settings (key, value) VALUES (?, ?)')

    if (settings.llmModel !== undefined) stmt.run('llmModel', settings.llmModel)
    if (settings.vlmModel !== undefined) stmt.run('vlmModel', settings.vlmModel)
    if (settings.videoFrameCount !== undefined) stmt.run('videoFrameCount', String(settings.videoFrameCount))
    if (settings.importanceRules !== undefined) stmt.run('importanceRules', settings.importanceRules)
}

// Last opened folder (stored alongside the settings as a plain key/value row)

export function getLastFolder(): string | null {
    const db = getDatabase()
    const row = db.prepare('SELECT value FROM ghost_settings WHERE key = ?').get('lastFolder') as { value: string } | undefined
    return row?.value || null
}

export function setLastFolder(folderPath: string): void {
    const db = getDatabase()
    db.prepare('INSERT OR REPLACE INTO ghost_settings (key, value) VALUES (?, ?)').run('lastFolder', folderPath)
}

export function closeDatabase(): void {
    if (db) {
        db.close()
        db = null
    }
}

export function clearAllAnalyses(): number {
    const db = getDatabase()
    const result = db.prepare('DELETE FROM file_analyses').run()
    console.log(`[Database] Cleared ${result.changes} cached analyses`)
    return result.changes
}

export function clearDirectoryAnalyses(dirPath: string): number {
    const db = getDatabase()
    const result = db.prepare('DELETE FROM file_analyses WHERE path LIKE ?').run(`${dirPath}%`)
    console.log(`[Database] Cleared ${result.changes} cached analyses for ${dirPath}`)
    return result.changes
}


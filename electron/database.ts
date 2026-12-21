import Database from 'better-sqlite3'
import path from 'path'
import { randomUUID } from 'crypto'
import { escapeLike } from './util'

let db: Database.Database | null = null
let dbPath: string | null = null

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
    category: string
    analyzedAt: number
}

export interface GhostSettings {
    llmModel: string
    vlmModel: string
    /** Describe images with the vision model before judging them (slower) */
    analyzeImages: boolean
    importanceRules: string
}

export const DEFAULT_SETTINGS: GhostSettings = {
    llmModel: 'gpt-oss:20b',
    vlmModel: 'qwen3-vl:8b',
    analyzeImages: false,
    importanceRules: '',
}

/**
 * Bump when the judging prompt or skill changes in a way that makes old scores incomparable.
 * Cached analyses made with another version are dropped on startup.
 */
export const JUDGE_VERSION = '2'

/** Tell the database where to live. Must be called before the first query. */
export function configureDatabase(directory: string): void {
    dbPath = path.join(directory, 'spacescope.db')
}

export function initDatabase(): Database.Database {
    if (db) return db
    if (!dbPath) throw new Error('configureDatabase() must be called before the database is used')

    db = new Database(dbPath)
    db.pragma('journal_mode = WAL')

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

        CREATE TABLE IF NOT EXISTS app_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    `)

    // Added in 0.2.0
    const columns = db.prepare(`PRAGMA table_info(file_analyses)`).all() as { name: string }[]
    if (!columns.some(c => c.name === 'category')) {
        db.exec(`ALTER TABLE file_analyses ADD COLUMN category TEXT DEFAULT 'unknown'`)
    }

    // Scores from an older judging method are not comparable with new ones
    if (getAppValue<string>('judgeVersion', '') !== JUDGE_VERSION) {
        db.exec('DELETE FROM file_analyses')
        setAppValue('judgeVersion', JUDGE_VERSION)
    }

    return db
}

export function getDatabase(): Database.Database {
    return db || initDatabase()
}

export function closeDatabase(): void {
    if (db) {
        db.close()
        db = null
    }
}

// Generic app state (window bounds, recent folders, preferences), stored as JSON

export function getAppValue<T>(key: string, fallback: T): T {
    const row = getDatabase().prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return fallback
    try {
        return JSON.parse(row.value) as T
    } catch {
        return fallback
    }
}

export function setAppValue(key: string, value: unknown): void {
    getDatabase().prepare('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
}

// File analyses

/** LIKE pattern matching everything inside `dirPath` (but not siblings that merely share its prefix) */
function insideDirectoryPattern(dirPath: string): string {
    const separator = dirPath.includes('\\') ? '\\' : '/'
    const base = dirPath.endsWith(separator) ? dirPath : dirPath + separator
    return `${escapeLike(base)}%`
}

export function upsertFileAnalysis(analysis: Omit<FileAnalysis, 'id' | 'analyzedAt'>): FileAnalysis {
    const database = getDatabase()
    const now = Date.now()
    const existing = database.prepare('SELECT id FROM file_analyses WHERE path = ?').get(analysis.path) as { id: string } | undefined
    const id = existing?.id || randomUUID()

    database.prepare(`
        INSERT INTO file_analyses (id, path, name, size, type, extension, modifiedAt, summary, importance, category, analyzedAt)
        VALUES (@id, @path, @name, @size, @type, @extension, @modifiedAt, @summary, @importance, @category, @analyzedAt)
        ON CONFLICT(path) DO UPDATE SET
            name = excluded.name, size = excluded.size, type = excluded.type, extension = excluded.extension,
            modifiedAt = excluded.modifiedAt, summary = excluded.summary, importance = excluded.importance,
            category = excluded.category, analyzedAt = excluded.analyzedAt
    `).run({ ...analysis, modifiedAt: Math.round(analysis.modifiedAt), id, analyzedAt: now })

    return { ...analysis, id, analyzedAt: now }
}

/** A cached analysis is only reused while the item is unchanged (same modification time) */
export function getFileAnalysisByModifiedAt(filePath: string, modifiedAt: number): FileAnalysis | null {
    const result = getDatabase()
        .prepare('SELECT * FROM file_analyses WHERE path = ? AND modifiedAt = ?')
        .get(filePath, Math.round(modifiedAt)) as FileAnalysis | undefined
    return result || null
}

export function getAllAnalysesForDirectory(dirPath: string): FileAnalysis[] {
    return getDatabase()
        .prepare(`SELECT * FROM file_analyses WHERE path LIKE ? ESCAPE '\\'`)
        .all(insideDirectoryPattern(dirPath)) as FileAnalysis[]
}

export function deleteAnalysesUnder(targetPath: string): void {
    getDatabase()
        .prepare(`DELETE FROM file_analyses WHERE path = ? OR path LIKE ? ESCAPE '\\'`)
        .run(targetPath, insideDirectoryPattern(targetPath))
}

export function clearAllAnalyses(): number {
    return getDatabase().prepare('DELETE FROM file_analyses').run().changes
}

// Ghost settings

export function getSettings(): GhostSettings {
    const rows = getDatabase().prepare('SELECT key, value FROM ghost_settings').all() as { key: string, value: string }[]
    const settings: GhostSettings = { ...DEFAULT_SETTINGS }
    for (const row of rows) {
        if (row.key === 'llmModel') settings.llmModel = row.value
        else if (row.key === 'vlmModel') settings.vlmModel = row.value
        else if (row.key === 'analyzeImages') settings.analyzeImages = row.value === 'true'
        else if (row.key === 'importanceRules') settings.importanceRules = row.value
    }
    // Up to 0.1.0 a default rubric was stored here; that rubric now lives in the skill itself
    if (settings.importanceRules.startsWith('Rate the importance of this file from 0-100 based on:')
        && settings.importanceRules.trim().endsWith('active projects')) {
        settings.importanceRules = ''
    }
    return settings
}

export function saveSettings(settings: Partial<GhostSettings>): void {
    const stmt = getDatabase().prepare('INSERT OR REPLACE INTO ghost_settings (key, value) VALUES (?, ?)')
    if (typeof settings.llmModel === 'string') stmt.run('llmModel', settings.llmModel)
    if (typeof settings.vlmModel === 'string') stmt.run('vlmModel', settings.vlmModel)
    if (typeof settings.analyzeImages === 'boolean') stmt.run('analyzeImages', String(settings.analyzeImages))
    if (typeof settings.importanceRules === 'string') stmt.run('importanceRules', settings.importanceRules)
}

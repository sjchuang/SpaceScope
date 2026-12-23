import fs from 'fs/promises'
import path from 'path'
// Bundled as text by esbuild (--loader:.md=text)
import fileImportanceSkill from './skills/file-importance/SKILL.md'
import { canPull, type ModelInfo } from '../src/lib/models'

// The skill body (without its YAML front matter) is the system prompt for importance judgments
const FILE_IMPORTANCE_SKILL = fileImportanceSkill.replace(/^---[\s\S]*?---\s*/, '').trim()

/**
 * Ollama API endpoint. Honours OLLAMA_HOST like Ollama's own tools do; the default uses the
 * IPv4 address because "localhost" may resolve to IPv6, where Ollama does not listen.
 */
function ollamaApiUrl(): string {
    const host = (process.env.OLLAMA_HOST || '').trim()
    if (!host) return 'http://127.0.0.1:11434/api'
    const withScheme = /^https?:\/\//i.test(host) ? host : `http://${host}`
    const url = withScheme.replace(/\/+$/, '').replace('://0.0.0.0', '://127.0.0.1')
    return `${/:\d+$/.test(url) ? url : `${url}:11434`}/api`
}

const OLLAMA_API = ollamaApiUrl()

/** Where Ollama listens, for the other parts of the app that talk to it */
export const ollamaApiBase = (): string => OLLAMA_API

export interface OllamaResponse {
    model: string
    response: string
    done: boolean
}

/**
 * Call Ollama LLM for text generation
 */
export async function callOllamaLLM(
    prompt: string,
    model: string,
    extra: { system?: string, format?: 'json', options?: Record<string, number> } = {}
): Promise<string> {
    try {
        const response = await fetch(`${OLLAMA_API}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                prompt,
                stream: false,
                ...extra
            })
        })

        if (!response.ok) {
            throw new Error(`Ollama API error: ${response.status} ${response.statusText}`)
        }

        const data = await response.json() as OllamaResponse
        return data.response || ''
    } catch (error) {
        console.error('[AI Service] LLM call failed:', error)
        throw error
    }
}

/**
 * Call Ollama VLM for image analysis
 */
export async function callOllamaVLM(imagePath: string, prompt: string, model: string): Promise<string> {
    try {
        // Read image and convert to base64
        const imageBuffer = await fs.readFile(imagePath)
        const base64Image = imageBuffer.toString('base64')

        const response = await fetch(`${OLLAMA_API}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                prompt,
                images: [base64Image],
                stream: false
            })
        })

        if (!response.ok) {
            throw new Error(`Ollama VLM API error: ${response.status} ${response.statusText}`)
        }

        const data = await response.json() as OllamaResponse
        return data.response || ''
    } catch (error) {
        console.error('[AI Service] VLM call failed:', error)
        throw error
    }
}

/**
 * One-sentence description of an image, made by the vision model
 */
export async function describeImage(imagePath: string, model: string): Promise<string> {
    const description = await callOllamaVLM(
        imagePath,
        'Describe this image in one sentence. Say whether it is a photo, a screenshot, a diagram, a scan of a document, or something else.',
        model
    )
    return description.trim().slice(0, 400)
}

/** The same for a picture that is already in memory (base64), such as one attached to a question */
export async function describeImageData(base64Image: string, model: string): Promise<string> {
    const response = await fetch(`${OLLAMA_API}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120000),
        body: JSON.stringify({
            model,
            prompt: 'Describe this image in detail: what it shows, any text, numbers or labels that can be read in it, and whether it is a photo, a screenshot, a chart, a scan of a document, or something else.',
            images: [base64Image],
            stream: false,
        }),
    })
    if (!response.ok) throw new Error(`Ollama VLM API error: ${response.status} ${response.statusText}`)
    return ((await response.json() as OllamaResponse).response || '').trim().slice(0, 2500)
}

/**
 * Get file extension category for analysis routing
 */
export function getFileCategory(extension: string): 'text' | 'image' | 'video' | 'audio' | 'binary' {
    const ext = extension.toLowerCase()

    const textExtensions = ['.txt', '.md', '.json', '.js', '.ts', '.tsx', '.jsx', '.py', '.html', '.css', '.xml', '.yaml', '.yml', '.csv', '.log', '.sh', '.bash', '.zsh', '.env', '.gitignore', '.dockerfile', '.makefile']
    const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff', '.svg', '.ico']
    const videoExtensions = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv', '.wmv', '.m4v']
    const audioExtensions = ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma']

    if (textExtensions.includes(ext)) return 'text'
    if (imageExtensions.includes(ext)) return 'image'
    if (videoExtensions.includes(ext)) return 'video'
    if (audioExtensions.includes(ext)) return 'audio'
    return 'binary'
}

/**
 * Quick importance assessment based on file/dir name patterns (no LLM call)
 * Returns { skip: true, score, summary } if we can skip LLM, otherwise { skip: false }
 */
export function quickAssess(
    name: string,
    isDirectory: boolean,
    language: 'English' | 'Traditional Chinese' = 'English'
): { skip: boolean; score?: number; summary?: string; category?: string } {
    const zh = language === 'Traditional Chinese'
    const lowerName = name.toLowerCase()

    // Directories that are always regenerable. Ambiguous names (tmp, build, dist, logs, env, ...)
    // are left to the model, which judges them by what they actually contain.
    const lowValueDirs = ['node_modules', '__pycache__', '.cache', '.next', 'venv', '.venv',
        '.nyc_output', '.pytest_cache', '.mypy_cache']

    // File patterns that are typically low importance
    const lowValuePatterns = [
        /^\.ds_store$/i,
        /^thumbs\.db$/i,
        /^desktop\.ini$/i,
        /\.pyc$/i,
        /\.pyo$/i,
        /\.class$/i,
        /\.o$/i,
        /\.obj$/i,
        /\.dll$/i,
        /\.so$/i,
        /\.dylib$/i,
        /\.min\.js$/i,
        /\.min\.css$/i,
        /\.map$/i,
        /\.lock$/i,
        /package-lock\.json$/i,
        /yarn\.lock$/i,
        /\.log$/i,
        /~$/,  // backup files
    ]

    // High value patterns
    const highValuePatterns = [
        /^readme/i,
        /^license/i,
        /^changelog/i,
        /^contributing/i,
        /^index\.(html|tsx?|jsx?)$/i,
        /^main\.(py|ts|js|go|rs)$/i,
        /^app\.(py|ts|js|tsx|jsx)$/i,
        /^config/i,
        /^\.env\.example$/i,
    ]

    if (isDirectory) {
        if (lowValueDirs.includes(lowerName)) {
            return {
                skip: true, score: 5, category: lowerName === 'node_modules' || lowerName.includes('venv') ? 'dependency' : 'cache',
                summary: zh ? `可自動重新產生的資料夾（${name}），刪除後工具會自動重建。` : `Regenerable folder (${name}); tools recreate it automatically when needed.`,
            }
        }
    } else {
        // Check low value patterns
        for (const pattern of lowValuePatterns) {
            if (pattern.test(name)) {
                return {
                    skip: true, score: 10, category: /\.log$/i.test(name) ? 'log' : 'build-output',
                    summary: zh ? `自動產生的檔案（${name}），可以重新產生。` : `Generated file (${name}); it can be regenerated.`,
                }
            }
        }

        // Check high value patterns
        for (const pattern of highValuePatterns) {
            if (pattern.test(name)) {
                return {
                    skip: true, score: 85, category: /^(readme|license|changelog|contributing)/i.test(name) ? 'document' : 'source-code',
                    summary: zh ? `專案的重要檔案（${name}），通常是關鍵設定、文件或程式進入點。` : `Key project file (${name}); usually essential configuration, documentation or an entry point.`,
                }
            }
        }
    }

    return { skip: false }
}

/**
 * Everything we know about an item, handed to the model as a fact sheet
 */
export interface ItemFacts {
    name: string
    kind: 'file' | 'directory'
    path: string
    size: number
    createdAt: number
    modifiedAt: number
    /** Files: coarse type derived from the extension */
    category?: string
    /** Text files: the beginning of the file */
    contentExcerpt?: string
    /** Images: what the vision model saw */
    imageDescription?: string
    /** Directories: immediate children */
    children?: { name: string, type: 'file' | 'directory', size: number }[]
}

export interface Judgment {
    summary: string
    score: number
    category: string
}

function formatSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let value = bytes, unit = 0
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
    return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

function describeDate(timestamp: number): string {
    const days = Math.floor((Date.now() - timestamp) / 86400000)
    const age = days <= 0 ? 'today'
        : days < 60 ? `${days} day${days === 1 ? '' : 's'} ago`
            : days < 730 ? `${Math.round(days / 30)} months ago`
                : `${(days / 365).toFixed(1)} years ago`
    return `${new Date(timestamp).toISOString().slice(0, 10)} (${age})`
}

const MAX_EXCERPT_CHARS = 1500
const MAX_LISTED_CHILDREN = 30

function buildFactSheet(facts: ItemFacts): string {
    const lines = [
        `Name: ${facts.name}`,
        `Kind: ${facts.kind}${facts.category ? ` (${facts.category})` : ''}`,
        `Size: ${formatSize(facts.size)}`,
        `Modified: ${describeDate(facts.modifiedAt)}`,
        `Created: ${describeDate(facts.createdAt)}`,
        `Located in: ${path.dirname(facts.path)}`,
    ]

    if (facts.kind === 'directory') {
        const children = [...(facts.children || [])].sort((a, b) => b.size - a.size)
        const listed = children.slice(0, MAX_LISTED_CHILDREN)
            .map(c => `- ${c.name}${c.type === 'directory' ? '/' : ''} (${formatSize(c.size)})`)
        lines.push(`Contains ${children.length} item${children.length === 1 ? '' : 's'}${children.length > listed.length ? `, largest ${listed.length} shown` : ''}:`)
        lines.push('<listing>', ...(listed.length ? listed : ['(empty)']), '</listing>')
    } else if (facts.imageDescription) {
        lines.push('What the image shows (described by a vision model):', '<content>', facts.imageDescription, '</content>')
    } else if (facts.contentExcerpt !== undefined) {
        const excerpt = facts.contentExcerpt.slice(0, MAX_EXCERPT_CHARS)
        lines.push('Beginning of the file:', '<content>', excerpt.trim() ? excerpt : '(empty)', '</content>')
    } else {
        lines.push('Content: not readable as text, judge from the facts above.')
    }

    return lines.join('\n')
}

/**
 * Parse the model's JSON answer. Tolerates text around the object.
 * Throws when no usable score is found, so a failed judgment is never mistaken for a real one.
 */
export function parseJudgment(response: string): Judgment {
    let parsed: any = null
    const candidates = [response.trim(), response.match(/\{[\s\S]*\}/)?.[0]]
    for (const candidate of candidates) {
        if (!candidate) continue
        try { parsed = JSON.parse(candidate); break } catch { }
    }

    const rawScore = parsed?.score ?? response.match(/"?score"?\s*[:=]\s*"?(\d{1,3})/i)?.[1]
    const score = Math.round(Number(rawScore))
    if (rawScore === undefined || rawScore === null || rawScore === '' || !Number.isFinite(score) || score < 0 || score > 100) {
        throw new Error(`No valid score in model answer: ${response.slice(0, 200)}`)
    }

    return {
        score,
        summary: typeof parsed?.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim().slice(0, 300) : 'No summary provided.',
        category: typeof parsed?.category === 'string' && parsed.category.trim() ? parsed.category.trim().toLowerCase() : 'unknown',
    }
}

/**
 * Judge one file or folder with the file-importance skill: summary, category and score in a single LLM call.
 * Throws if the model cannot be reached or gives no usable answer.
 */
export async function judgeItem(
    facts: ItemFacts,
    userRules: string,
    model: string,
    summaryLanguage = 'English'
): Promise<Judgment> {
    let system = FILE_IMPORTANCE_SKILL
    if (summaryLanguage !== 'English') {
        system += `\n\n## Language\n\nWrite the \`summary\` in ${summaryLanguage}. Keep \`category\` exactly as listed above, in English.`
    }
    if (userRules.trim()) {
        system += `\n\n## The owner's own rules\n\nThe owner of these files added the rules below. Where they conflict with the guidance above, follow the owner's rules.\n\n${userRules.trim()}`
    }

    const prompt = `Judge this item.\n\n${buildFactSheet(facts)}`
    const response = await callOllamaLLM(prompt, model, {
        system,
        format: 'json',
        // Repeatable answers (fixed seed, no sampling), and enough context for the skill plus the fact sheet
        options: { temperature: 0, seed: 7, num_ctx: 8192 },
    })
    return parseJudgment(response)
}

export type OllamaModelInfo = ModelInfo

export interface OllamaStatus {
    running: boolean
    version: string | null
    models: OllamaModelInfo[]
}

/**
 * Ollama version and the installed models that can generate text (embedding-only models are left out)
 */
export async function getOllamaStatus(): Promise<OllamaStatus> {
    const getJson = async (endpoint: string, body?: unknown) => {
        const response = await fetch(`${OLLAMA_API}/${endpoint}`, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(5000),
        })
        if (!response.ok) throw new Error(`Ollama API error: ${response.status}`)
        return await response.json() as any
    }

    try {
        const [version, tags] = await Promise.all([getJson('version'), getJson('tags')])
        const models = await Promise.all((tags.models || []).map(async (m: any): Promise<OllamaModelInfo | null> => {
            let capabilities: string[] | null = null
            try { capabilities = (await getJson('show', { model: m.name })).capabilities || null } catch { }
            // Older Ollama versions report no capabilities: keep the model and assume text only
            if (capabilities && !capabilities.includes('completion')) return null
            return {
                name: m.name, size: m.size || 0,
                vision: !!capabilities?.includes('vision'),
                tools: !!capabilities?.includes('tools'),
                thinking: !!capabilities?.includes('thinking'),
            }
        }))
        return {
            running: true,
            version: version.version || null,
            models: (models.filter(Boolean) as OllamaModelInfo[]).sort((a, b) => a.name.localeCompare(b.name)),
        }
    } catch {
        return { running: false, version: null, models: [] }
    }
}

export interface PullProgress {
    name: string
    /** What Ollama is doing, in its own words ("pulling manifest", "verifying sha256 digest", ...) */
    status: string
    /** 0-100 */
    percent: number
    done: boolean
    error?: string
}

/**
 * Download a model through Ollama, reporting progress. Resolves with the last state:
 * `done` without `error` means the model is installed.
 */
export async function pullModel(name: string, onProgress: (progress: PullProgress) => void, signal: AbortSignal): Promise<PullProgress> {
    const state: PullProgress = { name, status: 'starting', percent: 0, done: false }
    const finish = (error?: string): PullProgress => {
        state.done = true
        if (error) state.error = error
        onProgress({ ...state })
        return { ...state }
    }
    if (!canPull(name)) return finish('This model cannot be downloaded from here')

    try {
        const response = await fetch(`${OLLAMA_API}/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({ model: name, stream: true }),
        })
        if (!response.ok || !response.body) {
            let detail = ''
            try { detail = (await response.json() as { error?: string }).error || '' } catch { /* no body */ }
            return finish(detail || `Ollama error ${response.status}`)
        }

        // A model comes as several layers, each with its own byte count
        const layers = new Map<string, { total: number, completed: number }>()
        let succeeded = false
        let failure = ''
        let lastReport = 0
        const decoder = new TextDecoder()
        let buffered = ''
        const handleLine = (line: string) => {
            if (!line.trim()) return
            let data: any
            try { data = JSON.parse(line) } catch { return }
            if (data.error) { failure = String(data.error); return }
            if (typeof data.status === 'string') state.status = data.status
            if (data.status === 'success') succeeded = true
            if (data.digest && data.total) layers.set(data.digest, { total: data.total, completed: data.completed || 0 })
            let total = 0, completed = 0
            for (const layer of layers.values()) { total += layer.total; completed += layer.completed }
            // Never go backwards when a new layer is announced
            if (total > 0) state.percent = Math.max(state.percent, Math.min(99, Math.floor(completed / total * 100)))
            if (Date.now() - lastReport > 200) { lastReport = Date.now(); onProgress({ ...state }) }
        }
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            buffered += decoder.decode(chunk, { stream: true })
            let newline: number
            while ((newline = buffered.indexOf('\n')) >= 0) {
                handleLine(buffered.slice(0, newline))
                buffered = buffered.slice(newline + 1)
            }
        }
        handleLine(buffered)
        if (failure) return finish(failure)
        if (!succeeded) return finish('The download ended early')
        state.percent = 100
        return finish()
    } catch (error) {
        if (signal.aborted) return finish('cancelled')
        const message = error instanceof Error ? error.message : String(error)
        return finish(/fetch failed|ECONNREFUSED/i.test(message) ? 'Ollama is not running' : message)
    }
}

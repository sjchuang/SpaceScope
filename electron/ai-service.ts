import { exec } from 'child_process'
import { promisify } from 'util'
import fs from 'fs/promises'
import path from 'path'
import os from 'os'
import ffmpeg from 'fluent-ffmpeg'

const execAsync = promisify(exec)

// Ollama API endpoint (force IPv4 to avoid connection issues)
const OLLAMA_API = 'http://127.0.0.1:11434/api'

export interface OllamaResponse {
    model: string
    response: string
    done: boolean
}

/**
 * Call Ollama LLM for text generation
 */
export async function callOllamaLLM(prompt: string, model: string): Promise<string> {
    try {
        const response = await fetch(`${OLLAMA_API}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                prompt,
                stream: false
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
 * Analyze a text file and return summary
 */
export async function analyzeTextFile(content: string, model: string): Promise<string> {
    const prompt = `Analyze the following file content and provide a brief summary (2-3 sentences) describing what this file contains and its purpose:

---
${content.slice(0, 4000)}
---

Summary:`

    return await callOllamaLLM(prompt, model)
}

/**
 * Analyze a directory based on its name and child file names
 */
export async function analyzeDirectory(dirName: string, childNames: string[], model: string): Promise<string> {
    const childList = childNames.slice(0, 50).join(', ')
    const prompt = `Analyze this directory based on its name and contents:

Directory Name: ${dirName}
Contains: ${childList}${childNames.length > 50 ? ` ... and ${childNames.length - 50} more items` : ''}

Provide a brief summary (2-3 sentences) describing what this folder likely contains and its purpose.

Summary:`

    return await callOllamaLLM(prompt, model)
}

/**
 * Score directory importance based on name and child file names
 */
export async function scoreDirectoryImportance(
    dirName: string,
    childNames: string[],
    rules: string,
    model: string
): Promise<number> {
    const childList = childNames.slice(0, 50).join(', ')
    const prompt = `Based on the following directory information and scoring rules, assign an importance score from 0 to 100.

Directory Name: ${dirName}
Contains: ${childList}${childNames.length > 50 ? ` ... and ${childNames.length - 50} more items` : ''}

Scoring Rules:
${rules}

Respond with ONLY a number between 0 and 100, nothing else.`

    try {
        const response = await callOllamaLLM(prompt, model)
        const score = parseInt(response.trim(), 10)

        if (isNaN(score) || score < 0 || score > 100) {
            console.warn(`[AI Service] Invalid directory importance score: ${response}, defaulting to 50`)
            return 50
        }

        return score
    } catch (error) {
        console.error('[AI Service] Directory importance scoring failed:', error)
        return 50
    }
}

/**
 * Analyze an image file and return summary
 */
export async function analyzeImage(imagePath: string, model: string): Promise<string> {
    const prompt = `Describe this image in 2-3 sentences. What does it show? Is it a screenshot, photo, diagram, or something else?`
    return await callOllamaVLM(imagePath, prompt, model)
}

/**
 * Extract frames from a video file
 */
export async function extractVideoFrames(videoPath: string, frameCount: number): Promise<string[]> {
    const tempDir = path.join(os.tmpdir(), `spacescope-frames-${Date.now()}`)
    await fs.mkdir(tempDir, { recursive: true })

    return new Promise((resolve, reject) => {
        // Get video duration first
        ffmpeg.ffprobe(videoPath, (err, metadata) => {
            if (err) {
                reject(err)
                return
            }

            const duration = metadata.format.duration || 10
            const interval = duration / (frameCount + 1)

            const framePaths: string[] = []
            let completed = 0

            for (let i = 1; i <= frameCount; i++) {
                const timestamp = interval * i
                const outputPath = path.join(tempDir, `frame-${i}.jpg`)
                framePaths.push(outputPath)

                ffmpeg(videoPath)
                    .seekInput(timestamp)
                    .outputOptions(['-vframes 1', '-q:v 2'])
                    .output(outputPath)
                    .on('end', () => {
                        completed++
                        if (completed === frameCount) {
                            resolve(framePaths)
                        }
                    })
                    .on('error', (err) => {
                        console.error(`[AI Service] Frame extraction error at ${timestamp}s:`, err)
                        completed++
                        if (completed === frameCount) {
                            resolve(framePaths.filter(p => {
                                try {
                                    fs.access(p)
                                    return true
                                } catch {
                                    return false
                                }
                            }))
                        }
                    })
                    .run()
            }
        })
    })
}

/**
 * Analyze a video file using multiple frame samples
 */
export async function analyzeVideo(videoPath: string, model: string, frameCount: number): Promise<string> {
    try {
        const framePaths = await extractVideoFrames(videoPath, frameCount)

        if (framePaths.length === 0) {
            return 'Unable to extract frames from video for analysis.'
        }

        // Analyze each frame
        const frameDescriptions: string[] = []
        for (const framePath of framePaths) {
            try {
                const description = await callOllamaVLM(
                    framePath,
                    'Briefly describe what you see in this video frame (1 sentence).',
                    model
                )
                frameDescriptions.push(description)
            } catch (error) {
                console.warn(`[AI Service] Failed to analyze frame ${framePath}:`, error)
            }
        }

        // Clean up temp files
        for (const framePath of framePaths) {
            try {
                await fs.unlink(framePath)
            } catch { }
        }

        // Summarize all frame descriptions
        if (frameDescriptions.length === 0) {
            return 'Video frames could not be analyzed.'
        }

        const combinedPrompt = `Based on these descriptions of different frames from a video, provide a 2-3 sentence summary of what the video contains:

${frameDescriptions.map((d, i) => `Frame ${i + 1}: ${d}`).join('\n')}

Video summary:`

        return await callOllamaLLM(combinedPrompt, model.replace('devstral', 'gpt-oss').replace(':24b', ':20b')) // Use LLM for final summary
    } catch (error) {
        console.error('[AI Service] Video analysis failed:', error)
        return 'Failed to analyze video content.'
    }
}

/**
 * Score file importance based on summary and rules
 */
export async function scoreImportance(
    fileName: string,
    fileType: string,
    summary: string,
    rules: string,
    model: string
): Promise<number> {
    const prompt = `Based on the following file information and scoring rules, assign an importance score from 0 to 100.

File Name: ${fileName}
File Type: ${fileType}
Summary: ${summary}

Scoring Rules:
${rules}

Respond with ONLY a number between 0 and 100, nothing else.`

    try {
        const response = await callOllamaLLM(prompt, model)
        const score = parseInt(response.trim(), 10)

        if (isNaN(score) || score < 0 || score > 100) {
            console.warn(`[AI Service] Invalid importance score: ${response}, defaulting to 50`)
            return 50
        }

        return score
    } catch (error) {
        console.error('[AI Service] Importance scoring failed:', error)
        return 50 // Default to medium importance on error
    }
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
export function quickAssess(name: string, isDirectory: boolean): { skip: boolean; score?: number; summary?: string } {
    const lowerName = name.toLowerCase()

    // Directories that are typically low importance
    const lowValueDirs = ['node_modules', '.git', '__pycache__', '.cache', 'dist', 'build', '.next',
        '.vscode', '.idea', 'venv', '.venv', 'env', '.env', 'vendor', 'coverage', '.nyc_output',
        'tmp', 'temp', '.tmp', 'logs', 'log', '.pytest_cache', '.mypy_cache', 'target']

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
            return { skip: true, score: 5, summary: `System/cache directory: ${name}. Typically safe to delete or regenerate.` }
        }
    } else {
        // Check low value patterns
        for (const pattern of lowValuePatterns) {
            if (pattern.test(name)) {
                return { skip: true, score: 10, summary: `Generated/cache file: ${name}. Can be regenerated.` }
            }
        }

        // Check high value patterns
        for (const pattern of highValuePatterns) {
            if (pattern.test(name)) {
                return { skip: true, score: 85, summary: `Important project file: ${name}. Likely contains critical configuration or documentation.` }
            }
        }
    }

    return { skip: false }
}

/**
 * Unified analysis: get summary AND score in one LLM call
 */
export async function analyzeAndScore(
    name: string,
    typeInfo: string,
    context: string,
    rules: string,
    model: string
): Promise<{ summary: string; score: number }> {
    // Very short prompt for speed
    const prompt = `${typeInfo}: ${name}
${context.slice(0, 300)}

Score 0-100 based on: ${rules.slice(0, 100)}

Reply ONLY:
SUMMARY: [one sentence]
SCORE: [number]`

    try {
        const response = await callOllamaLLM(prompt, model)

        // Parse response
        const lines = response.trim().split('\n')
        let summary = ''
        let score = 50

        for (const line of lines) {
            if (line.startsWith('SUMMARY:')) {
                summary = line.replace('SUMMARY:', '').trim()
            } else if (line.startsWith('SCORE:')) {
                const scoreStr = line.replace('SCORE:', '').trim()
                const parsed = parseInt(scoreStr, 10)
                if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) {
                    score = parsed
                }
            }
        }

        if (!summary) {
            summary = response.slice(0, 200)
        }

        return { summary, score }
    } catch (error) {
        console.error('[AI Service] analyzeAndScore failed:', error)
        return { summary: `Failed to analyze ${name}`, score: 50 }
    }
}

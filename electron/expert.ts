// The data management expert: a conversation with a local language model through Ollama.
// The model can ask for tools to be run; the tools themselves live in the window, next to the
// scan they read (src/lib/expertTools.ts). This side only talks to Ollama.
// Bundled as text by esbuild (--loader:.md=text)
import expertSkill from './skills/data-expert/SKILL.md'
import { ollamaApiBase } from './ai-service'

const EXPERT_SKILL = expertSkill.replace(/^---[\s\S]*?---\s*/, '').trim()

export interface ToolCall {
    name: string
    arguments: Record<string, unknown>
}

export interface ChatMessage {
    role: 'user' | 'assistant' | 'tool'
    content: string
    /** On assistant messages that asked for tools */
    toolCalls?: ToolCall[]
    /** On tool messages: which tool this is the result of */
    toolName?: string
    /** On user messages: attached pictures, base64 */
    images?: string[]
}

export interface ExpertRequest {
    model: string
    messages: ChatMessage[]
    /** Tool definitions in Ollama's format; empty to chat without tools */
    tools: unknown[]
    /** What the scan looks like right now, written by the window */
    context: string
    /** The interface language, as a hint for the first reply */
    language: string
}

export type ExpertReply =
    | { ok: true, content: string, toolCalls: ToolCall[], toolsUnsupported: boolean }
    | { ok: false, reason: 'ollama-not-running' | 'model-missing' | 'cancelled' | 'error', message?: string }

export interface ExpertEvents {
    /** A piece of the answer as it is written */
    onText: (text: string) => void
    /** The model is reasoning before it answers */
    onThinking: () => void
    /** What was written so far is void: the model is asked again */
    onRestart: () => void
}

// A question may carry attached files (see src/lib/attachments.ts for their budget)
const MAX_MESSAGE_CHARS = 40000
const MAX_IMAGES = 5
const MAX_IMAGE_CHARS = 4 * 1024 * 1024
const MAX_CONTEXT_CHARS = 8000

// Ollama gives up on the whole reply when a model writes a tool call that is not valid JSON,
// which small models do with Windows paths: "C:\Users" has a backslash JSON does not allow
const BAD_TOOL_CALL = /error parsing tool call|invalid character .* in string escape|unexpected end of JSON input/i
const TOOL_CALL_RETRIES = 2

function toolCallCorrection(detail: string): string {
    const raw = /raw='([\s\S]*?)', err=/.exec(detail)?.[1]
    return [
        'Your last tool call could not be read because its arguments were not valid JSON' + (raw ? `: ${raw.slice(0, 300)}` : '.'),
        'Make the call again. Write every path with forward slashes, for example "C:/Users/me/Downloads", never with a single backslash.',
    ].join('\n')
}

function systemPrompt(request: ExpertRequest): string {
    const language = request.language === 'zh-TW' ? 'Traditional Chinese as used in Taiwan' : 'English'
    return [
        EXPERT_SKILL,
        '## What the user has open',
        request.context.slice(0, MAX_CONTEXT_CHARS),
        `The interface is set to ${language}. Use that language unless the user writes in another one.`,
    ].join('\n\n')
}

/** Only what Ollama needs, with sizes kept in check: the window is not trusted to send sane input */
function toOllamaMessages(request: ExpertRequest, correction = ''): unknown[] {
    const messages: unknown[] = [{ role: 'system', content: systemPrompt(request) }]
    for (const message of request.messages) {
        if (!message || typeof message.content !== 'string') continue
        const content = message.content.slice(0, MAX_MESSAGE_CHARS)
        if (message.role === 'user') {
            const images = (Array.isArray(message.images) ? message.images : [])
                .filter(image => typeof image === 'string' && image.length <= MAX_IMAGE_CHARS).slice(0, MAX_IMAGES)
            messages.push({ role: 'user', content, ...(images.length ? { images } : {}) })
        } else if (message.role === 'assistant') {
            const calls = Array.isArray(message.toolCalls) ? message.toolCalls : []
            messages.push({
                role: 'assistant',
                content,
                ...(calls.length ? { tool_calls: calls.map(call => ({ function: { name: String(call.name), arguments: call.arguments || {} } })) } : {}),
            })
        } else if (message.role === 'tool') {
            messages.push({ role: 'tool', content, tool_name: String(message.toolName || '') })
        }
    }
    if (correction) messages.push({ role: 'system', content: correction })
    return messages
}

function parseArguments(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object') return raw as Record<string, unknown>
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw)
            if (parsed && typeof parsed === 'object') return parsed
        } catch { /* not JSON: no arguments */ }
    }
    return {}
}

async function streamChat(request: ExpertRequest, withTools: boolean, events: ExpertEvents, signal: AbortSignal, correction = '') {
    const response = await fetch(`${ollamaApiBase()}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
            model: request.model,
            messages: toOllamaMessages(request, correction),
            stream: true,
            ...(withTools && request.tools.length ? { tools: request.tools } : {}),
            // Room for the guide, the scan summary and a few tool results
            options: { num_ctx: 16384, temperature: 0.3 },
        }),
    })

    if (!response.ok || !response.body) {
        let detail = ''
        try { detail = (await response.json() as { error?: string }).error || '' } catch { /* no body */ }
        return { status: response.status, detail, content: '', toolCalls: [] as ToolCall[] }
    }

    let content = ''
    const toolCalls: ToolCall[] = []
    let streamError = ''
    const decoder = new TextDecoder()
    let buffered = ''

    const handleLine = (line: string) => {
        if (!line.trim()) return
        let data: any
        try { data = JSON.parse(line) } catch { return }
        if (data.error) {
            streamError = String(data.error)
            return
        }
        const message = data.message
        if (!message) return
        if (message.thinking) events.onThinking()
        if (typeof message.content === 'string' && message.content) {
            content += message.content
            events.onText(message.content)
        }
        for (const call of message.tool_calls || []) {
            const name = call?.function?.name
            if (typeof name === 'string' && name) toolCalls.push({ name, arguments: parseArguments(call.function.arguments) })
        }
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

    return { status: streamError ? 500 : 200, detail: streamError, content, toolCalls }
}

/** One turn of the conversation: the model either answers or asks for tools to be run */
export async function askExpert(request: ExpertRequest, events: ExpertEvents, signal: AbortSignal): Promise<ExpertReply> {
    try {
        let result = await streamChat(request, true, events, signal)
        let toolsUnsupported = false
        // Some models cannot call tools: carry on as a plain conversation over the scan summary
        if (result.status === 400 && /does not support tools/i.test(result.detail)) {
            toolsUnsupported = true
            result = await streamChat(request, false, events, signal)
        }
        // A tool call the server could not read: say what was wrong and let the model try again
        for (let attempt = 0; attempt < TOOL_CALL_RETRIES && result.status !== 200 && BAD_TOOL_CALL.test(result.detail); attempt++) {
            events.onRestart()
            result = await streamChat(request, !toolsUnsupported, events, signal, toolCallCorrection(result.detail))
        }
        if (result.status === 404) return { ok: false, reason: 'model-missing', message: request.model }
        if (result.status !== 200) return { ok: false, reason: 'error', message: result.detail || `Ollama error ${result.status}` }
        return { ok: true, content: result.content, toolCalls: result.toolCalls, toolsUnsupported }
    } catch (error) {
        if (signal.aborted) return { ok: false, reason: 'cancelled' }
        const message = error instanceof Error ? error.message : String(error)
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
        if (/ECONNREFUSED|fetch failed|ENOTFOUND|EADDRNOTAVAIL/i.test(`${message} ${cause}`)) return { ok: false, reason: 'ollama-not-running' }
        return { ok: false, reason: 'error', message }
    }
}

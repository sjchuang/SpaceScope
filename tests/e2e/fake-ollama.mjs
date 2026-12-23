// A stand-in for the Ollama server, so the AI features can be tested without a real model.
// It scores items by name with fixed rules, which makes every run repeatable.
import http from 'node:http'

const RULES = [
    [/cache|\.tmp/i, 5, 'cache', 'Regenerable cache data.'],
    [/delete/i, 12, 'temporary', 'Looks like a leftover that is safe to remove.'],
    [/nested|video/i, 40, 'data', 'Replaceable data of unclear origin.'],
    [/media|picture/i, 70, 'media', 'Personal media worth keeping.'],
    [/documents|report|notes|hidden|secret/i, 90, 'document', 'Authored documents that cannot be recreated.'],
]

function judge(prompt) {
    const name = /^Name: (.*)$/m.exec(prompt)?.[1] || ''
    for (const [pattern, score, category, summary] of RULES) {
        if (pattern.test(name)) return { category, summary, score }
    }
    return { category: 'unknown', summary: `Nothing known about ${name}.`, score: 55 }
}

/**
 * The expert's side of a conversation. With tools on offer it first asks to look inside the
 * scanned folder, then answers from what came back, naming the biggest entry as a path.
 */
function chatReply(payload) {
    const messages = payload.messages || []
    const last = messages[messages.length - 1] || {}
    const system = messages.find(m => m.role === 'system')?.content || ''
    const root = /^Scanned folder: (.*?) \u2014 /m.exec(system)?.[1] || ''
    const say = (text) => [
        { message: { role: 'assistant', content: '', thinking: 'Let me see.' }, done: false },
        ...text.match(/[\s\S]{1,12}/g).map(piece => ({ message: { role: 'assistant', content: piece }, done: false })),
        { message: { role: 'assistant', content: '' }, done: true },
    ]
    // A model that thinks and then stops without writing anything, until it is asked again
    if (/quiet/i.test(last.content || '')) {
        return [{ message: { role: 'assistant', content: '', thinking: 'Hmm.' }, done: false }, { message: { role: 'assistant', content: '' }, done: true }]
    }
    // What arrived with the question is echoed, so tests can see what the model was given
    if (last.role === 'user' && last.images?.length) return say(`I can see ${last.images.length} picture(s).`)
    if (last.role === 'user' && /<attached-file|\[Attached /.test(last.content || '')) {
        const rows = /<attached-file name="([^"]+)">\n([\s\S]*?)\n<\/attached-file>/.exec(last.content)
        const note = /\[Attached [^\]]*\]/.exec(last.content)?.[0] || ''
        return say(rows ? `File ${rows[1]} starts with: ${rows[2].split('\n')[0]}` : `Note: ${note}`)
    }
    if (/slow/i.test(last.content || '')) {
        return Array.from({ length: 400 }, (_, i) => ({ message: { role: 'assistant', content: `word${i} ` }, done: false }))
    }
    // A model that writes a Windows path into a tool call without escaping it: the real server
    // gives up on the reply with this error, until the model is told what was wrong
    if (/backslash/i.test(last.content || '') && last.role === 'user') {
        return [
            { message: { role: 'assistant', content: 'Half an answer ' }, done: false },
            { error: `error parsing tool call: raw='{"limit":10,"path":"C\\AppData"}', err=invalid character 'A' in string escape code` },
        ]
    }
    if (last.role === 'system' && /not valid JSON/.test(last.content)) {
        const asked = messages[messages.length - 2] || {}
        if (/twice/i.test(asked.content || '') && !chatReply.failedTwice) {
            chatReply.failedTwice = true
            return [{ error: `error parsing tool call: raw='{"path":"C\\Again"}', err=invalid character 'A' in string escape code` }]
        }
        return say(`Corrected after: ${/arguments were not valid JSON: (.*)/.exec(last.content)?.[1] || 'nothing'}`)
    }
    // Requests to do something in the app are answered with the matching action tool
    const inside = (name) => root + (root.includes('\\') ? '\\' : '/') + name
    const call = (name, args) => [
        { message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: false },
        { message: { role: 'assistant', content: '' }, done: true },
    ]
    if (payload.tools?.length && last.role === 'user') {
        if (/go to the biggest/i.test(last.content)) return call('show_item', { path: inside('media') })
        if (/delete the risky/i.test(last.content)) return call('move_to_recycle_bin', { paths: [inside('.venv/Lib/big.dll'), inside('.git/pack'), inside('runs/last.ckpt')] })
        if (/empty the recycle bin/i.test(last.content)) return call('open_recycle_bin', {})
        if (/delete the leftovers/i.test(last.content)) return call('move_to_recycle_bin', { paths: [inside('delete-me.bin'), inside('delete-this-folder')] })
    }
    if (last.role === 'tool' && last.tool_name !== 'list_folder') return say(`Result: ${last.content.split('\n')[0]}`)
    if (payload.tools?.length && last.role === 'user' && !/Now write your answer/.test(last.content)) {
        return [
            { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'list_folder', arguments: { path: root } } }] }, done: false },
            { message: { role: 'assistant', content: '' }, done: true },
        ]
    }
    if (last.role === 'tool') {
        const biggest = /^- (.*?) \| ([\d.]+ \w+)/m.exec(last.content) || []
        const item = (biggest[1] || '').replace(/[\\/]$/, '')
        return say(`**${item.split(/[\\/]/).pop()}** takes the most space.\n\n- \`${item}\` holds ${biggest[2]}\n- Nothing else comes close\n\n| Item | Size |\n|---|---|\n| top | ${biggest[2]} |`)
    }
    return say(`You asked: ${last.content}`)
}

/** Start the fake server. `failFor` makes generate calls for matching item names fail. */
export function startFakeOllama({ failFor = null } = {}) {
    const requests = []
    const pulled = []
    const server = http.createServer((req, res) => {
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', () => {
            const send = (status, data) => {
                res.writeHead(status, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify(data))
            }
            const payload = body ? JSON.parse(body) : {}
            requests.push({ url: req.url, payload })
            if (req.url === '/api/version') return send(200, { version: '9.9.9-test' })
            if (req.url === '/api/tags') {
                return send(200, { models: [
                    { name: 'test-llm:1b', size: 1024 ** 3 },
                    { name: 'test-vlm:2b', size: 2 * 1024 ** 3 },
                    { name: 'test-embed:latest', size: 512 * 1024 ** 2 },
                    ...pulled.map(name => ({ name, size: 3 * 1024 ** 3 })),
                ] })
            }
            if (req.url === '/api/show') {
                const capabilities = payload.model?.includes('embed') ? ['embedding']
                    : payload.model?.includes('vlm') ? ['completion', 'vision'] : ['completion', 'tools', 'thinking']
                return send(200, { capabilities })
            }
            if (req.url === '/api/pull') {
                // A download in a few steps, like the real server reports it
                const total = 1000
                const lines = [
                    { status: 'pulling manifest' },
                    ...[100, 400, 700, 1000].map(completed => ({ status: 'pulling abc', digest: 'sha256:abc', total, completed })),
                    { status: 'verifying sha256 digest' },
                    { status: 'success' },
                ]
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
                let i = 0
                const next = () => {
                    if (i >= lines.length) { pulled.push(payload.model); return res.end() }
                    res.write(JSON.stringify(lines[i++]) + '\n')
                    setTimeout(next, 120)
                }
                return next()
            }
            if (req.url === '/api/generate') {
                if (payload.images) return send(200, { response: 'A photo of a colourful chart icon.' })
                if (failFor && failFor.test(payload.prompt)) return send(500, { error: 'model exploded' })
                return send(200, { response: JSON.stringify(judge(payload.prompt)) })
            }
            if (req.url === '/api/chat') {
                // Like real models that were not trained to call tools
                if (payload.tools?.length && payload.model?.includes('vlm')) return send(400, { error: `registry.ollama.ai/library/${payload.model} does not support tools` })
                // Newline-delimited JSON, a piece at a time, like the real server streams it
                const lines = chatReply(payload)
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
                let i = 0
                const next = () => {
                    if (i >= lines.length) return res.end()
                    res.write(JSON.stringify(lines[i++]) + '\n')
                    setTimeout(next, 15)
                }
                return next()
            }
            send(404, { error: 'not found' })
        })
    })
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => {
            resolve({
                url: `http://127.0.0.1:${server.address().port}`,
                requests,
                close: () => new Promise(done => server.close(done)),
            })
        })
    })
}

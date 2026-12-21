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

/** Start the fake server. `failFor` makes generate calls for matching item names fail. */
export function startFakeOllama({ failFor = null } = {}) {
    const requests = []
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
                ] })
            }
            if (req.url === '/api/show') {
                const capabilities = payload.model?.includes('embed') ? ['embedding']
                    : payload.model?.includes('vlm') ? ['completion', 'vision'] : ['completion']
                return send(200, { capabilities })
            }
            if (req.url === '/api/generate') {
                if (payload.images) return send(200, { response: 'A photo of a colourful chart icon.' })
                if (failFor && failFor.test(payload.prompt)) return send(500, { error: 'model exploded' })
                return send(200, { response: JSON.stringify(judge(payload.prompt)) })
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

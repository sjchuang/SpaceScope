import { describe, expect, it } from 'vitest'
import { RECOMMENDED, canPull, missingRecommendations, pickModel, recommendationFor, resolveModel, type ModelInfo } from '../../src/lib/models'

const GB = 1024 ** 3
const model = (name: string, sizeGb: number, abilities: Partial<ModelInfo> = {}): ModelInfo => ({
    name, size: sizeGb * GB, vision: false, tools: true, thinking: false, ...abilities,
})

describe('choosing a model when the user has not', () => {
    it('prefers a tool-calling model from the suggested families for conversations', () => {
        const installed = [
            model('qwen3-vl:8b', 5.8, { vision: true }),
            model('qwen3.5:9b', 6.1, { vision: true }),
            model('gpt-oss:20b', 12.8),
        ]
        expect(pickModel(installed, 'chat')).toBe('gpt-oss:20b')
    })

    it('puts models from outside the Ollama library behind the library ones', () => {
        const installed = [
            model('hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ3_S', 12.1, { vision: true }),
            model('gpt-oss:20b', 12.8),
        ]
        expect(pickModel(installed, 'chat')).toBe('gpt-oss:20b')
        expect(pickModel([installed[0]], 'chat')).toBe(installed[0].name)
    })

    it('does not pick a model without tools while one with tools is there', () => {
        const installed = [model('qwen3.8:27b', 18, { tools: false }), model('some-new-model:7b', 5)]
        expect(pickModel(installed, 'chat')).toBe('some-new-model:7b')
    })

    it('falls back to the largest model of an unknown family', () => {
        expect(pickModel([model('alpha:3b', 2), model('beta:30b', 20)], 'chat')).toBe('beta:30b')
    })

    it('only considers models that can see for images, and prefers a quick one', () => {
        const installed = [
            model('gpt-oss:20b', 12.8),
            model('qwen3.8:27b', 18, { vision: true }),
            model('qwen3-vl:8b', 5.8, { vision: true }),
        ]
        expect(pickModel(installed, 'vision')).toBe('qwen3-vl:8b')
        expect(pickModel([installed[0]], 'vision')).toBe('')
    })

    it('has nothing to offer when nothing is installed', () => {
        expect(pickModel([], 'chat')).toBe('')
    })

    it('leaves an explicit choice alone, even when that model is gone', () => {
        const installed = [model('gpt-oss:20b', 12.8)]
        expect(resolveModel('removed:1b', installed, 'chat')).toBe('removed:1b')
        expect(resolveModel('', installed, 'chat')).toBe('gpt-oss:20b')
    })
})

describe('suggested models', () => {
    it('can all call tools, which the expert needs', () => {
        expect(RECOMMENDED.length).toBeGreaterThan(3)
        expect(RECOMMENDED.every(r => r.tools && r.sizeGb > 0)).toBe(true)
    })

    it('recognises an installed suggestion in any quantisation', () => {
        expect(recommendationFor('qwen3.5:9b')?.name).toBe('qwen3.5:9b')
        expect(recommendationFor('qwen3.5:9b-q8_0')?.name).toBe('qwen3.5:9b')
        expect(recommendationFor('qwen3.5:9')).toBeNull()
        expect(recommendationFor('hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ3_S')).toBeNull()
    })

    it('offers what is not installed yet, and only models that see for images', () => {
        const installed = [model('gpt-oss:20b', 12.8), model('qwen3.5:9b-q8_0', 10, { vision: true })]
        const forChat = missingRecommendations(installed, 'chat').map(r => r.name)
        expect(forChat).not.toContain('gpt-oss:20b')
        expect(forChat).not.toContain('qwen3.5:9b')
        expect(forChat).toContain('qwen3.8:27b')
        expect(missingRecommendations([], 'vision').every(r => r.vision)).toBe(true)
    })

    it('only lets suggested models be downloaded from the app', () => {
        expect(canPull('qwen3.8:27b')).toBe(true)
        expect(canPull('qwen3.8:27b; rm -rf /')).toBe(false)
        expect(canPull('someone/anything')).toBe(false)
    })
})

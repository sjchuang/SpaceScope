import { describe, expect, it } from 'vitest'
import { getFileCategory, parseJudgment, quickAssess } from '../../electron/ai-service'

describe('parseJudgment', () => {
    it('reads a clean JSON answer', () => {
        expect(parseJudgment('{"category": "Cache", "summary": " Build cache. ", "score": 5}'))
            .toEqual({ category: 'cache', summary: 'Build cache.', score: 5 })
    })

    it('finds the object inside surrounding text or a code fence', () => {
        const answer = 'Here is my answer:\n```json\n{"category":"secret","summary":"A key.","score":95}\n```'
        expect(parseJudgment(answer)).toMatchObject({ category: 'secret', score: 95 })
    })

    it('accepts numeric strings and rounds fractions', () => {
        expect(parseJudgment('{"summary":"x","score":"72"}').score).toBe(72)
        expect(parseJudgment('{"summary":"x","score":49.6}').score).toBe(50)
    })

    it('falls back to a score mentioned in malformed output', () => {
        expect(parseJudgment('category: log, score: 12, summary: old log').score).toBe(12)
    })

    it('fills in defaults for a missing summary or category', () => {
        expect(parseJudgment('{"score": 40}')).toEqual({ category: 'unknown', summary: 'No summary provided.', score: 40 })
    })

    it.each(['', 'I cannot judge this.', '{"summary":"x"}', '{"score": 140}', '{"score": -3}', '{"score": null}', '{"score": "high"}'])(
        'refuses an answer without a usable score: %s',
        (answer) => { expect(() => parseJudgment(answer)).toThrow() }
    )
})

describe('quickAssess', () => {
    it('recognises folders that are always regenerable', () => {
        expect(quickAssess('node_modules', true)).toMatchObject({ skip: true, score: 5, category: 'dependency' })
        expect(quickAssess('__pycache__', true)).toMatchObject({ skip: true, score: 5, category: 'cache' })
    })

    it('leaves ambiguous folder names to the model', () => {
        for (const name of ['tmp', 'temp', 'build', 'dist', 'logs', 'backup', 'Documents']) {
            expect(quickAssess(name, true).skip).toBe(false)
        }
    })

    it('recognises generated files and key project files', () => {
        expect(quickAssess('debug.log', false)).toMatchObject({ skip: true, score: 10, category: 'log' })
        expect(quickAssess('app.min.js', false)).toMatchObject({ skip: true, score: 10 })
        expect(quickAssess('README.md', false)).toMatchObject({ skip: true, score: 85, category: 'document' })
        expect(quickAssess('holiday.jpg', false).skip).toBe(false)
    })

    it('writes the summary in the requested language', () => {
        expect(quickAssess('node_modules', true, 'Traditional Chinese').summary).toMatch(/資料夾/)
        expect(quickAssess('node_modules', true, 'English').summary).toMatch(/folder/i)
    })
})

describe('getFileCategory', () => {
    it('sorts extensions into coarse kinds', () => {
        expect(getFileCategory('.MD')).toBe('text')
        expect(getFileCategory('.png')).toBe('image')
        expect(getFileCategory('.mkv')).toBe('video')
        expect(getFileCategory('.flac')).toBe('audio')
        expect(getFileCategory('.exe')).toBe('binary')
        expect(getFileCategory('')).toBe('binary')
    })
})

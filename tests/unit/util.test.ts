import { describe, expect, it } from 'vitest'
import path from 'path'
import { escapeLike, isInsidePath, isNewerVersion, looksBinary, mapWithConcurrency } from '../../electron/util'

describe('isNewerVersion', () => {
    it.each([
        ['v0.2.0', '0.1.0', true],
        ['0.1.1', '0.1.0', true],
        ['1.0.0', '0.9.9', true],
        ['0.10.0', '0.9.0', true],
        ['0.1.0', '0.1.0', false],
        ['v0.1.0', '0.2.0', false],
        ['0.2', '0.2.0', false],
        ['0.2.0-beta.1', '0.2.0', false],
        ['garbage', '0.1.0', false],
    ])('%s vs %s -> %s', (latest, current, expected) => {
        expect(isNewerVersion(latest, current)).toBe(expected)
    })
})

describe('isInsidePath', () => {
    it('accepts the root and anything below it (Windows)', () => {
        expect(isInsidePath('C:\\Data', 'C:\\Data', path.win32, true)).toBe(true)
        expect(isInsidePath('C:\\Data', 'C:\\Data\\a\\b.txt', path.win32, true)).toBe(true)
        expect(isInsidePath('C:\\Data', 'c:\\data\\A.txt', path.win32, true)).toBe(true)
        expect(isInsidePath('C:\\', 'C:\\Windows\\x', path.win32, true)).toBe(true)
    })

    it('rejects siblings, parents, traversal and other drives (Windows)', () => {
        expect(isInsidePath('C:\\Data', 'C:\\Database\\x', path.win32, true)).toBe(false)
        expect(isInsidePath('C:\\Data', 'C:\\', path.win32, true)).toBe(false)
        expect(isInsidePath('C:\\Data', 'C:\\Data\\..\\Windows', path.win32, true)).toBe(false)
        expect(isInsidePath('C:\\Data', 'D:\\Data\\x', path.win32, true)).toBe(false)
    })

    it('works with POSIX paths and respects case there', () => {
        expect(isInsidePath('/home/u/data', '/home/u/data/x', path.posix, false)).toBe(true)
        expect(isInsidePath('/home/u/data', '/home/u/data2', path.posix, false)).toBe(false)
        expect(isInsidePath('/home/u/data', '/home/u/Data/x', path.posix, false)).toBe(false)
        expect(isInsidePath('/', '/etc/passwd', path.posix, false)).toBe(true)
    })
})

describe('looksBinary', () => {
    it('treats plain and non-Latin text as text', () => {
        expect(looksBinary(Buffer.from('Hello\r\n\tworld\n'))).toBe(false)
        expect(looksBinary(Buffer.from('報告：營收成長 12%\n'))).toBe(false)
        expect(looksBinary(Buffer.alloc(0))).toBe(false)
    })

    it('recognises binary data', () => {
        expect(looksBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]))).toBe(true)
        expect(looksBinary(Buffer.alloc(100, 7))).toBe(true)
    })
})

describe('escapeLike', () => {
    it('escapes the LIKE wildcards and the escape character itself', () => {
        expect(escapeLike('C:\\my_files\\100%')).toBe('C:\\\\my\\_files\\\\100\\%')
        expect(escapeLike('plain')).toBe('plain')
    })
})

describe('mapWithConcurrency', () => {
    it('keeps results in order and never exceeds the limit', async () => {
        let running = 0, peak = 0
        const results = await mapWithConcurrency([5, 1, 4, 2, 3], 2, async (n) => {
            running++; peak = Math.max(peak, running)
            await new Promise(r => setTimeout(r, n * 3))
            running--
            return n * 10
        })
        expect(results).toEqual([50, 10, 40, 20, 30])
        expect(peak).toBe(2)
    })

    it('handles an empty list', async () => {
        expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([])
    })
})

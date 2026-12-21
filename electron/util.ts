import path from 'path'

/** Compare dotted numeric versions ("v0.2.0" vs "0.1.0"); pre-release suffixes are ignored */
export function isNewerVersion(latest: string, current: string): boolean {
    const parse = (v: string) => v.replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0)
    const a = parse(latest), b = parse(current)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] || 0) - (b[i] || 0)
        if (diff !== 0) return diff > 0
    }
    return false
}

/**
 * True when `target` is `root` itself or lies inside it.
 * `pathApi` and `caseInsensitive` default to the current platform; tests pass them explicitly.
 */
export function isInsidePath(
    root: string,
    target: string,
    pathApi: Pick<typeof path, 'resolve' | 'relative' | 'isAbsolute'> = path,
    caseInsensitive = process.platform === 'win32'
): boolean {
    let from = pathApi.resolve(root)
    let to = pathApi.resolve(target)
    if (caseInsensitive) { from = from.toLowerCase(); to = to.toLowerCase() }
    const relative = pathApi.relative(from, to)
    return relative === '' || (!relative.startsWith('..') && !pathApi.isAbsolute(relative))
}

/** Run `task` over `items` with at most `limit` running at once. Results keep the order of `items`. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length)
    let next = 0
    const worker = async () => {
        while (next < items.length) {
            const index = next++
            results[index] = await task(items[index], index)
        }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
    return results
}

/**
 * Does this start of a file look like binary data rather than text?
 * Text has no NUL bytes and next to no control characters apart from tabs and line breaks.
 */
export function looksBinary(chunk: Uint8Array): boolean {
    if (chunk.length === 0) return false
    let control = 0
    for (const byte of chunk) {
        if (byte === 0) return true
        if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 27 && byte !== 12) control++
    }
    return control / chunk.length > 0.02
}

/** Escape a string for use in a SQL LIKE pattern with `ESCAPE '\'` */
export function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&')
}

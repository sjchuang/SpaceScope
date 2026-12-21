const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** 1536 -> "1.5 KB". Three significant digits at most, so numbers stay easy to compare. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), UNITS.length - 1)
    const value = bytes / 1024 ** unit
    const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
    return `${value.toFixed(digits)} ${UNITS[unit]}`
}

export function formatNumber(value: number, locale?: string): string {
    return new Intl.NumberFormat(locale).format(value)
}

export function formatDate(ms: number, locale?: string): string {
    if (!ms) return '—'
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms))
}

export function formatShortDate(ms: number, locale?: string): string {
    if (!ms) return '—'
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(ms))
}

/** Share of `part` in `whole`, as text: "12%", "0.4%", "<0.1%" */
export function formatPercent(part: number, whole: number): string {
    if (!whole || !part) return '0%'
    const percent = (part / whole) * 100
    if (percent < 0.1) return '<0.1%'
    return `${percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`
}

export function formatDuration(ms: number): string {
    return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
}

/**
 * Build a file:// URL that works for both POSIX paths (/Users/a/b.png) and
 * Windows paths (C:\Users\a\b.png, \\server\share\b.png).
 */
export function toFileUrl(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/')
    const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')
    if (encoded.startsWith('//')) return `file:${encoded}` // UNC path
    return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

export type FileKind = 'image' | 'video' | 'audio' | 'archive' | 'code' | 'document' | 'other'

const KINDS: [FileKind, RegExp][] = [
    ['image', /\.(jpe?g|png|gif|webp|bmp|svg|ico|heic|tiff?|avif)$/i],
    ['video', /\.(mp4|mov|avi|mkv|webm|wmv|flv|m4v)$/i],
    ['audio', /\.(mp3|wav|ogg|flac|aac|m4a|wma)$/i],
    ['archive', /\.(zip|rar|7z|tar|gz|bz2|xz|iso|dmg|cab)$/i],
    ['code', /\.(js|jsx|ts|tsx|py|java|c|cc|cpp|h|hpp|cs|go|rs|rb|php|swift|kt|sh|ps1|html|css|scss|json|ya?ml|xml|toml|sql)$/i],
    ['document', /\.(pdf|docx?|xlsx?|pptx?|txt|md|rtf|csv|odt|ods|epub)$/i],
]

export function fileKind(name: string): FileKind {
    for (const [kind, pattern] of KINDS) if (pattern.test(name)) return kind
    return 'other'
}

/** Can the built-in player or image element show this file? */
export function previewKind(name: string): 'image' | 'video' | 'audio' | 'text' {
    if (/\.(jpe?g|png|gif|webp|bmp|svg|ico|avif)$/i.test(name)) return 'image'
    if (/\.(mp4|webm|m4v|mov)$/i.test(name)) return 'video'
    if (/\.(mp3|wav|ogg|flac|m4a|aac)$/i.test(name)) return 'audio'
    return 'text'
}

/** Split a path into the pieces shown as breadcrumbs: "C:\a\b" -> ["C:\", "a", "b"] */
export function splitPath(fullPath: string): string[] {
    const windows = /^[a-zA-Z]:[\\/]/.test(fullPath) || fullPath.startsWith('\\\\')
    if (windows) {
        const unc = fullPath.startsWith('\\\\')
        const parts = fullPath.replace(/^\\\\/, '').split(/[\\/]+/).filter(Boolean)
        if (unc) return [`\\\\${parts.slice(0, 2).join('\\')}`, ...parts.slice(2)]
        return [`${parts[0]}\\`, ...parts.slice(1)]
    }
    const parts = fullPath.split('/').filter(Boolean)
    return ['/', ...parts]
}

// Reads a file the user attached to a question, and turns it into something a language model
// can take in: plain text for text files, spreadsheets and documents; a small JPEG for pictures.
import fs from 'fs/promises'
import path from 'path'
import zlib from 'zlib'
import { looksBinary } from './util'
import { ATTACHMENT_TOKEN_BUDGET, trimToTokens, type AttachmentData } from '../src/lib/attachments'

const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_TEXT_BYTES = 512 * 1024
const MAX_ENTRY_BYTES = 48 * 1024 * 1024

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])
const TABLE_EXTENSIONS = new Set(['.csv', '.tsv'])
/** Formats that are known to be unreadable here, so no time is spent sniffing them */
const UNSUPPORTED_EXTENSIONS = new Set(['.pdf', '.doc', '.xls', '.ppt', '.zip', '.7z', '.rar', '.exe', '.dll', '.mp3', '.mp4', '.mov', '.mkv'])

export interface ReadOptions {
    /** The system locale, used to guess the encoding of old text files */
    locale?: string
    /** Loads and downsizes a picture; null when it is not a picture after all */
    loadImage?: (filePath: string) => { image: string, thumb: string } | null
}

// ---------------------------------------------------------------------------------------------
// ZIP (Office documents are ZIP archives of XML files)
// ---------------------------------------------------------------------------------------------

/** The files in a ZIP archive, by name. Entries are unpacked when asked for. */
export function readZip(archive: Buffer): Map<string, () => Buffer> {
    const entries = new Map<string, () => Buffer>()
    // The directory is at the end of the file, before an optional comment
    let end = -1
    for (let i = archive.length - 22; i >= Math.max(0, archive.length - 22 - 65535); i--) {
        if (archive.readUInt32LE(i) === 0x06054b50) { end = i; break }
    }
    if (end < 0) throw new Error('Not a ZIP archive')
    const count = archive.readUInt16LE(end + 10)
    let offset = archive.readUInt32LE(end + 16)

    for (let i = 0; i < count; i++) {
        if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) break
        const method = archive.readUInt16LE(offset + 10)
        const compressedSize = archive.readUInt32LE(offset + 20)
        const size = archive.readUInt32LE(offset + 24)
        const nameLength = archive.readUInt16LE(offset + 28)
        const extraLength = archive.readUInt16LE(offset + 30)
        const commentLength = archive.readUInt16LE(offset + 32)
        const localHeader = archive.readUInt32LE(offset + 42)
        const name = archive.toString('utf-8', offset + 46, offset + 46 + nameLength)
        offset += 46 + nameLength + extraLength + commentLength

        entries.set(name, () => {
            if (size > MAX_ENTRY_BYTES) throw new Error(`${name} is too large`)
            if (archive.readUInt32LE(localHeader) !== 0x04034b50) throw new Error('Damaged ZIP archive')
            const start = localHeader + 30 + archive.readUInt16LE(localHeader + 26) + archive.readUInt16LE(localHeader + 28)
            const data = archive.subarray(start, start + compressedSize)
            if (method === 0) return Buffer.from(data)
            if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES })
            throw new Error(`Unsupported compression in ${name}`)
        })
    }
    return entries
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
        if (code[0] === '#') {
            const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
            return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ''
        }
        return ENTITIES[code] ?? whole
    })
}

const xmlOf = (zip: Map<string, () => Buffer>, name: string): string => zip.get(name)?.().toString('utf-8') ?? ''

/** Every text run inside `xml` with the given tag (w:t, a:t, t), joined */
function textRuns(xml: string, tag: string): string {
    const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g')
    let text = ''
    for (let match = pattern.exec(xml); match; match = pattern.exec(xml)) text += decodeXml(match[1])
    return text
}

function numbered(names: Iterable<string>, pattern: RegExp): string[] {
    return [...names].filter(n => pattern.test(n))
        .sort((a, b) => Number(pattern.exec(a)![1]) - Number(pattern.exec(b)![1]))
}

// ---------------------------------------------------------------------------------------------
// Word, PowerPoint, Excel
// ---------------------------------------------------------------------------------------------

function docxText(zip: Map<string, () => Buffer>): string {
    const xml = xmlOf(zip, 'word/document.xml')
    const lines: string[] = []
    // Inside a table, the paragraphs of a row are collected into one line
    let row: string[] | null = null
    let cell: string[] | null = null
    const parts = /<w:tr[\s>]|<\/w:tr>|<w:tc[\s>]|<\/w:tc>|<w:p[\s>][\s\S]*?<\/w:p>/g
    for (let part = parts.exec(xml); part; part = parts.exec(xml)) {
        const tag = part[0]
        if (tag.startsWith('<w:tr')) row = []
        else if (tag === '</w:tr>') { if (row?.some(text => text)) lines.push(row.join(' | ')); row = null }
        else if (tag.startsWith('<w:tc')) cell = []
        else if (tag === '</w:tc>') { row?.push((cell || []).join(' ')); cell = null }
        else {
            // Tabs and line breaks inside a paragraph are elements of their own
            const body = tag.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br\/>/g, '<w:t>\n</w:t>')
            const text = textRuns(body, 'w:t')
            if (!text.trim()) continue
            if (cell) cell.push(text.trim())
            else lines.push(text)
        }
    }
    return lines.join('\n')
}

function pptxText(zip: Map<string, () => Buffer>): string {
    const slides = numbered(zip.keys(), /^ppt\/slides\/slide(\d+)\.xml$/)
    return slides.map((name, index) => {
        const paragraphs = xmlOf(zip, name).split(/<a:p[\s>]/).slice(1).map(p => textRuns(p, 'a:t')).filter(t => t.trim())
        return `Slide ${index + 1}:\n${paragraphs.join('\n')}`
    }).join('\n\n')
}

const attribute = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? ''

function columnIndex(reference: string): number {
    let index = 0
    for (const letter of /^[A-Z]+/.exec(reference)?.[0] || 'A') index = index * 26 + letter.charCodeAt(0) - 64
    return index - 1
}

/** Excel stores dates as a number of days; only the cell's style says that it is a date */
function dateStyles(zip: Map<string, () => Buffer>): Set<number> {
    const xml = xmlOf(zip, 'xl/styles.xml')
    const custom = new Set<number>()
    for (const tag of xml.match(/<numFmt\s[^>]*>/g) || []) {
        const code = decodeXml(attribute(tag, 'formatCode')).replace(/"[^"]*"|\[[^\]]*\]/g, '')
        if (/[ydmh]/i.test(code)) custom.add(Number(attribute(tag, 'numFmtId')))
    }
    const styles = new Set<number>()
    const cellFormats = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] || ''
    ;(cellFormats.match(/<xf\s[^>]*>/g) || []).forEach((tag, index) => {
        const format = Number(attribute(tag, 'numFmtId'))
        if ((format >= 14 && format <= 22) || (format >= 45 && format <= 47) || custom.has(format)) styles.add(index)
    })
    return styles
}

function excelDate(serial: number): string {
    // Day 25569 is 1970-01-01
    const date = new Date(Math.round((serial - 25569) * 86400000))
    if (Number.isNaN(date.getTime())) return String(serial)
    const iso = date.toISOString()
    return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ')
}

const csvCell = (value: string): string => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value

function xlsxText(zip: Map<string, () => Buffer>, maxChars: number): { text: string, truncated: boolean } {
    const shared = xmlOf(zip, 'xl/sharedStrings.xml').split(/<si[\s>]/).slice(1).map(item => textRuns(item, 't'))
    const dates = dateStyles(zip)
    const names = (xmlOf(zip, 'xl/workbook.xml').match(/<sheet\s[^>]*>/g) || []).map(tag => decodeXml(attribute(tag, 'name')))
    const sheets = numbered(zip.keys(), /^xl\/worksheets\/sheet(\d+)\.xml$/)

    let text = ''
    let truncated = false
    for (const [index, sheetFile] of sheets.entries()) {
        if (text.length >= maxChars) { truncated = true; break }
        const xml = xmlOf(zip, sheetFile)
        if (sheets.length > 1 || names[index]) text += `${text ? '\n' : ''}Sheet "${names[index] || index + 1}":\n`
        const rowPattern = /<row[\s>][\s\S]*?<\/row>/g
        for (let row = rowPattern.exec(xml); row; row = rowPattern.exec(xml)) {
            const cells: string[] = []
            const cellPattern = /<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
            for (let cell = cellPattern.exec(row[0]); cell; cell = cellPattern.exec(row[0])) {
                const tag = ` ${cell[1]}`
                const type = attribute(tag, 't')
                const raw = /<v>([\s\S]*?)<\/v>/.exec(cell[2] || '')?.[1] ?? ''
                let value: string
                if (type === 's') value = shared[Number(raw)] ?? ''
                else if (type === 'inlineStr') value = textRuns(cell[2] || '', 't')
                else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
                else if ((!type || type === 'n') && raw && dates.has(Number(attribute(tag, 's') || -1))) value = excelDate(Number(raw))
                else value = decodeXml(raw)
                cells[columnIndex(attribute(tag, 'r'))] = value
            }
            if (!cells.some(c => c)) continue
            text += Array.from(cells, c => csvCell(c ?? '')).join(',') + '\n'
            if (text.length >= maxChars) { truncated = true; break }
        }
    }
    return { text: text.trimEnd(), truncated }
}

// ---------------------------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------------------------

function legacyEncoding(locale: string): string {
    const lower = locale.toLowerCase()
    if (/^zh-(tw|hk|mo|hant)/.test(lower)) return 'big5'
    if (lower.startsWith('zh')) return 'gbk'
    if (lower.startsWith('ja')) return 'shift_jis'
    if (lower.startsWith('ko')) return 'euc-kr'
    return 'windows-1252'
}

/** Text files come in UTF-8 nowadays, but spreadsheets exported years ago often do not */
export function decodeText(bytes: Buffer, locale = 'en'): string {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    const utf8 = new TextDecoder('utf-8').decode(bytes)
    // A character cut in half at the very end does not count against UTF-8
    if (!utf8.slice(0, -3).includes('\ufffd')) return utf8.replace(/\ufffd+$/, '')
    try {
        return new TextDecoder(legacyEncoding(locale)).decode(bytes)
    } catch {
        return utf8
    }
}

// ---------------------------------------------------------------------------------------------

/** Read one attached file. Never throws: what went wrong is reported in `problem`. */
export async function readAttachment(filePath: string, options: ReadOptions = {}): Promise<AttachmentData> {
    const name = path.basename(filePath)
    const extension = path.extname(name).toLowerCase()
    const result: AttachmentData = { name, path: filePath, size: 0, kind: 'unsupported' }
    // More than one question's worth is kept, so the window can share it out between files
    const maxChars = ATTACHMENT_TOKEN_BUDGET * 4
    const keep = (text: string, cut = false) => {
        const trimmed = trimToTokens(text.replace(/\r\n?/g, '\n').replace(/\u0000/g, ''), ATTACHMENT_TOKEN_BUDGET)
        result.text = trimmed.text
        result.truncated = cut || trimmed.truncated
        if (!trimmed.text.trim()) { delete result.text; result.problem = 'empty' }
    }

    try {
        const stats = await fs.stat(filePath)
        if (!stats.isFile()) return { ...result, problem: 'unsupported' }
        result.size = stats.size
        if (stats.size === 0) return { ...result, problem: 'empty' }

        if (IMAGE_EXTENSIONS.has(extension)) {
            result.kind = 'image'
            if (stats.size > MAX_FILE_BYTES) return { ...result, problem: 'too-large' }
            const loaded = options.loadImage?.(filePath)
            if (!loaded) return { ...result, problem: 'unreadable' }
            return { ...result, ...loaded }
        }

        if (UNSUPPORTED_EXTENSIONS.has(extension)) return { ...result, problem: 'unsupported' }

        if (extension === '.docx' || extension === '.xlsx' || extension === '.pptx') {
            result.kind = extension === '.xlsx' ? 'table' : 'document'
            if (stats.size > MAX_FILE_BYTES) return { ...result, problem: 'too-large' }
            const zip = readZip(await fs.readFile(filePath))
            if (extension === '.xlsx') {
                const sheet = xlsxText(zip, maxChars)
                keep(sheet.text, sheet.truncated)
            } else {
                keep(extension === '.docx' ? docxText(zip) : pptxText(zip))
            }
            return result
        }

        const handle = await fs.open(filePath, 'r')
        let bytes: Buffer
        try {
            const length = Math.min(stats.size, MAX_TEXT_BYTES)
            bytes = (await handle.read(Buffer.alloc(length), 0, length, 0)).buffer
        } finally {
            await handle.close()
        }
        const utf16 = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
        if (!utf16 && looksBinary(bytes.subarray(0, 4096))) return { ...result, problem: 'unsupported' }
        result.kind = TABLE_EXTENSIONS.has(extension) ? 'table' : 'text'
        keep(decodeText(bytes, options.locale), stats.size > bytes.length)
        return result
    } catch {
        return { ...result, problem: 'unreadable' }
    }
}

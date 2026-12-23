import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { decodeText, readAttachment, readZip } from '../../electron/attachments'
import { ATTACHMENT_TOKEN_BUDGET, composeMessage, estimateTokens, trimToTokens, type AttachmentData } from '../../src/lib/attachments'

/** A ZIP archive like Office writes them: deflated entries and a central directory */
function zip(files: Record<string, string>, { store = false } = {}): Buffer {
    const locals: Buffer[] = []
    const central: Buffer[] = []
    let offset = 0
    for (const [name, content] of Object.entries(files)) {
        const raw = Buffer.from(content, 'utf-8')
        const data = store ? raw : zlib.deflateRawSync(raw)
        const nameBytes = Buffer.from(name, 'utf-8')
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt16LE(store ? 0 : 8, 8)
        local.writeUInt32LE(data.length, 18)
        local.writeUInt32LE(raw.length, 22)
        local.writeUInt16LE(nameBytes.length, 26)
        const header = Buffer.alloc(46)
        header.writeUInt32LE(0x02014b50, 0)
        header.writeUInt16LE(store ? 0 : 8, 10)
        header.writeUInt32LE(data.length, 20)
        header.writeUInt32LE(raw.length, 24)
        header.writeUInt16LE(nameBytes.length, 28)
        header.writeUInt32LE(offset, 42)
        locals.push(local, nameBytes, data)
        central.push(header, nameBytes)
        offset += 30 + nameBytes.length + data.length
    }
    const directory = Buffer.concat(central)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(Object.keys(files).length, 8)
    end.writeUInt16LE(Object.keys(files).length, 10)
    end.writeUInt32LE(directory.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, directory, end])
}

let dir: string
const put = (name: string, content: string | Buffer) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, content)
    return file
}

beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spacescope-attach-')) })
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('reading ZIP archives', () => {
    it('unpacks deflated and stored entries', () => {
        for (const store of [false, true]) {
            const entries = readZip(zip({ 'a.txt': 'hello', 'dir/b.txt': 'x'.repeat(5000) }, { store }))
            expect([...entries.keys()]).toEqual(['a.txt', 'dir/b.txt'])
            expect(entries.get('a.txt')!().toString()).toBe('hello')
            expect(entries.get('dir/b.txt')!().length).toBe(5000)
        }
    })

    it('refuses something that is not an archive', () => {
        expect(() => readZip(Buffer.from('just some text that is long enough to look at'))).toThrow(/Not a ZIP/)
    })
})

describe('attached files', () => {
    it('reads plain text and marks CSV as a table', async () => {
        const text = await readAttachment(put('notes.md', '# Title\r\n\r\nBody & more\r\n'))
        expect(text).toMatchObject({ name: 'notes.md', kind: 'text', text: '# Title\n\nBody & more\n', truncated: false })
        const csv = await readAttachment(put('sales.csv', 'month,amount\nJan,10\nFeb,12\n'))
        expect(csv.kind).toBe('table')
        expect(csv.text).toContain('Feb,12')
    })

    it('reads old Big5 files on a Traditional Chinese system, and UTF-16', async () => {
        // "月份,金額" in Big5
        const big5 = Buffer.from([0xa4, 0xeb, 0xa5, 0xf7, 0x2c, 0xaa, 0xf7, 0xc3, 0x42, 0x0a, 0x31, 0x2c, 0x32, 0x0a])
        expect((await readAttachment(put('old.csv', big5), { locale: 'zh-TW' })).text).toBe('月份,金額\n1,2\n')
        const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('報表\n', 'utf16le')])
        expect((await readAttachment(put('wide.txt', utf16))).text).toBe('報表\n')
        expect(decodeText(Buffer.from('plain ascii'))).toBe('plain ascii')
        // A character cut in half at the end of what was read does not turn the file into Big5
        expect(decodeText(Buffer.from('中文', 'utf-8').subarray(0, 5), 'zh-TW')).toBe('中')
    })

    it('gives only the first part of a long file, and says so', async () => {
        const long = await readAttachment(put('long.log', 'line of text\n'.repeat(20000)))
        expect(long.truncated).toBe(true)
        expect(estimateTokens(long.text!)).toBeLessThanOrEqual(ATTACHMENT_TOKEN_BUDGET)
        expect(long.text!.endsWith('line of text')).toBe(true)
    })

    it('reads the text of a Word document', async () => {
        const xml = '<w:document><w:body>'
            + '<w:p><w:r><w:t>Quarterly </w:t></w:r><w:r><w:t xml:space="preserve">report &amp; plan</w:t></w:r></w:p>'
            + '<w:p><w:pPr/></w:p>'
            + '<w:p><w:r><w:t>Name</w:t><w:tab/><w:t>Total</w:t></w:r></w:p>'
            + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Kind</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Kept for</w:t></w:r></w:p></w:tc></w:tr>'
            + '<w:tr><w:tc><w:p><w:r><w:t>Photos</w:t></w:r></w:p><w:p><w:r><w:t>and videos</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Forever</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            + '<w:p><w:r><w:t>The end</w:t></w:r></w:p>'
            + '</w:body></w:document>'
        const doc = await readAttachment(put('report.docx', zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': xml })))
        expect(doc).toMatchObject({ kind: 'document', text: 'Quarterly report & plan\nName\tTotal\nKind | Kept for\nPhotos and videos | Forever\nThe end' })
    })

    it('reads the slides of a presentation in order', async () => {
        const slide = (text: string) => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`
        const deck = await readAttachment(put('deck.pptx', zip({
            'ppt/slides/slide10.xml': slide('Last'), 'ppt/slides/slide2.xml': slide('Second'), 'ppt/slides/slide1.xml': slide('First'),
        })))
        expect(deck.text).toBe('Slide 1:\nFirst\n\nSlide 2:\nSecond\n\nSlide 3:\nLast')
    })

    it('reads a spreadsheet as rows, with shared strings, gaps and dates', async () => {
        const sheet = '<worksheet><sheetData>'
            + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Note, with comma</t></is></c></row>'
            + '<row r="2"><c r="A2" s="1"><v>46014</v></c><c r="B2"><v>1250.5</v></c><c r="C2" t="b"><v>1</v></c></row>'
            + '<row r="4"><c r="A4" s="2" t="n"><v>46327</v></c><c r="B4" s="0" t="n"><v>46327</v></c></row>'
            + '<row r="3"><c r="A3"/></row>'
            + '</sheetData></worksheet>'
        const book = await readAttachment(put('book.xlsx', zip({
            'xl/workbook.xml': '<workbook><sheets><sheet name="Sales &amp; costs" sheetId="1" r:id="rId1"/></sheets></workbook>',
            'xl/sharedStrings.xml': '<sst><si><t>Date</t></si><si><r><t>Amo</t></r><r><t>unt</t></r></si></sst>',
            'xl/styles.xml': '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>'
                + '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164" fontId="0"/></cellXfs></styleSheet>',
            'xl/worksheets/sheet1.xml': sheet,
        })))
        expect(book.kind).toBe('table')
        expect(book.text).toBe('Sheet "Sales & costs":\nDate,Amount,,"Note, with comma"\n2025-12-23,1250.5,TRUE\n2026-11-01,46327')
    })

    it('says plainly when a file cannot be read', async () => {
        expect(await readAttachment(put('scan.pdf', '%PDF-1.7 ...'))).toMatchObject({ kind: 'unsupported', problem: 'unsupported' })
        expect(await readAttachment(put('blob.dat', Buffer.from([0, 1, 2, 3, 0, 0, 255, 254, 0, 9])))).toMatchObject({ problem: 'unsupported' })
        expect(await readAttachment(put('nothing.txt', ''))).toMatchObject({ problem: 'empty' })
        expect(await readAttachment(put('broken.docx', 'not a zip at all, but long enough'))).toMatchObject({ kind: 'document', problem: 'unreadable' })
        expect(await readAttachment(path.join(dir, 'missing.txt'))).toMatchObject({ problem: 'unreadable' })
        expect(await readAttachment(dir)).toMatchObject({ problem: 'unsupported' })
    })

    it('hands pictures to the image loader', async () => {
        const file = put('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
        expect(await readAttachment(file, { loadImage: () => ({ image: 'QUJD', thumb: 'data:image/jpeg;base64,QQ==' }) }))
            .toMatchObject({ kind: 'image', image: 'QUJD', thumb: 'data:image/jpeg;base64,QQ==' })
        expect(await readAttachment(file, { loadImage: () => null })).toMatchObject({ kind: 'image', problem: 'unreadable' })
    })
})

describe('what the model is given', () => {
    const attachment = (name: string, extra: Partial<AttachmentData>): AttachmentData => ({ name, path: `C:\\${name}`, size: 2048, kind: 'text', ...extra })

    it('counts CJK text as heavier than Latin text', () => {
        expect(estimateTokens('abcdefgh')).toBe(2)
        expect(estimateTokens('資料管理')).toBe(4)
        expect(trimToTokens('short', 10)).toEqual({ text: 'short', truncated: false })
        const cut = trimToTokens('一二三四五六七八九十', 4)
        expect(cut).toEqual({ text: '一二三四', truncated: true })
    })

    it('is just the question when nothing is attached', () => {
        expect(composeMessage('How big is it?', [])).toBe('How big is it?')
    })

    it('puts the files before the question and shares the room between them', () => {
        const big = 'x'.repeat(ATTACHMENT_TOKEN_BUDGET * 8)
        const message = composeMessage('Compare them', [attachment('a.txt', { text: big }), attachment('b.csv', { text: 'k,v\n1,2', kind: 'table' })])
        expect(message.endsWith('\n\nCompare them')).toBe(true)
        expect(message).toContain('<attached-file name="b.csv">\nk,v\n1,2\n</attached-file>\n(That was all of b.csv (spreadsheet, 2.0 KB).)')
        expect(message).toContain('Only the first part of a.txt')
        expect(estimateTokens(message)).toBeLessThan(ATTACHMENT_TOKEN_BUDGET * 0.6)
    })

    it('tells the model what it can and cannot see', () => {
        const picture = attachment('shot.png', { kind: 'image', image: 'QUJD' })
        expect(composeMessage('What is this?', [picture])).toContain('[Attached image: shot.png (image, 2.0 KB). You can see it.]')
        expect(composeMessage('What is this?', [picture], new Map([['shot.png', 'A chart of sales.']]))).toContain('a vision model describes it as: A chart of sales.')
        expect(composeMessage('What is this?', [picture], new Map([['shot.png', null]]))).toContain('No installed model can look at images')
        expect(composeMessage('And this?', [attachment('x.pdf', { kind: 'unsupported', problem: 'unsupported' })])).toContain('could not be read (unsupported format)')
    })
})

import { Fragment, type ReactNode } from 'react'

interface MarkdownProps {
    text: string
    /** Lets a piece of `code` become a link, for example a path that exists in the scan */
    renderCode?: (code: string) => ReactNode | null
}

/** Inline formatting: `code`, **bold**, *italic*. Anything else stays as it was written. */
function renderInline(text: string, renderCode: MarkdownProps['renderCode'], keyPrefix: string): ReactNode[] {
    const parts: ReactNode[] = []
    const pattern = /(`+)([^`]+?)\1|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\*([^*\s][^*\n]*?)\*|\[([^\]\n]+)\]\((?:[^)\n]+)\)/g
    let last = 0
    let match: RegExpExecArray | null
    let index = 0
    while ((match = pattern.exec(text))) {
        if (match.index > last) parts.push(text.slice(last, match.index))
        const key = `${keyPrefix}-${index++}`
        if (match[2] !== undefined) {
            const code = match[2]
            parts.push(<Fragment key={key}>{renderCode?.(code) ?? <code className="md-code">{code}</code>}</Fragment>)
        } else if (match[3] !== undefined || match[4] !== undefined) {
            parts.push(<strong key={key} className="font-semibold text-white">{renderInline(match[3] ?? match[4], renderCode, key)}</strong>)
        } else if (match[5] !== undefined) {
            parts.push(<em key={key}>{renderInline(match[5], renderCode, key)}</em>)
        } else {
            // Links are shown as their text: the app never navigates anywhere
            parts.push(match[6])
        }
        last = match.index + match[0].length
    }
    if (last < text.length) parts.push(text.slice(last))
    return parts
}

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line)
const isTableDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
const listItem = (line: string) => /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(line)

/**
 * The small part of Markdown that language models actually use in answers: paragraphs,
 * headings, lists, tables and code. It builds React elements only, so nothing a model
 * writes can turn into live HTML.
 */
export function Markdown({ text, renderCode }: MarkdownProps) {
    const lines = text.replace(/\r\n/g, '\n').split('\n')
    const blocks: ReactNode[] = []
    let i = 0
    let key = 0

    while (i < lines.length) {
        const line = lines[i]

        if (!line.trim()) { i++; continue }

        if (/^\s*>/.test(line)) {
            const quoted: string[] = []
            while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*>\s?/, ''))
            blocks.push(
                <div key={key++} className="md-quote">
                    <Markdown text={quoted.join('\n')} renderCode={renderCode} />
                </div>
            )
            continue
        }

        const fence = /^\s*```/.exec(line)
        if (fence) {
            const body: string[] = []
            i++
            while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
            i++
            blocks.push(<pre key={key++} className="md-pre">{body.join('\n')}</pre>)
            continue
        }

        const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line)
        if (heading) {
            blocks.push(<p key={key++} className="font-semibold text-white mt-1">{renderInline(heading[2], renderCode, `h${key}`)}</p>)
            i++
            continue
        }

        if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
            blocks.push(<hr key={key++} className="border-white/10" />)
            i++
            continue
        }

        if (isTableRow(line) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
            const header = cells(line)
            const rows: string[][] = []
            i += 2
            while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]))
            const tableKey = key++
            blocks.push(
                <div key={tableKey} className="overflow-x-auto">
                    <table className="md-table">
                        <thead><tr>{header.map((cell, c) => <th key={c}>{renderInline(cell, renderCode, `t${tableKey}h${c}`)}</th>)}</tr></thead>
                        <tbody>
                            {rows.map((row, r) => (
                                <tr key={r}>{row.map((cell, c) => <td key={c}>{renderInline(cell, renderCode, `t${tableKey}r${r}c${c}`)}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )
            continue
        }

        const first = listItem(line)
        if (first) {
            const ordered = /\d/.test(first[2])
            const items: { text: string, nested: boolean }[] = []
            const baseIndent = first[1].length
            while (i < lines.length) {
                const item = listItem(lines[i])
                if (item) {
                    items.push({ text: item[3], nested: item[1].length > baseIndent + 1 })
                    i++
                } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
                    // A wrapped line belongs to the item above it
                    items[items.length - 1].text += ' ' + lines[i].trim()
                    i++
                } else break
            }
            const listKey = key++
            const List = ordered ? 'ol' : 'ul'
            blocks.push(
                <List key={listKey} className={ordered ? 'md-ol' : 'md-ul'}>
                    {items.map((item, n) => (
                        <li key={n} className={item.nested ? 'ml-4 list-[circle]' : undefined}>{renderInline(item.text, renderCode, `l${listKey}i${n}`)}</li>
                    ))}
                </List>
            )
            continue
        }

        const paragraph: string[] = []
        while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^\s*#{1,6}\s/.test(lines[i]) && !listItem(lines[i]) && !/^\s*>/.test(lines[i])
            && !(isTableRow(lines[i]) && i + 1 < lines.length && isTableDivider(lines[i + 1]))) {
            paragraph.push(lines[i++])
        }
        const paragraphKey = key++
        blocks.push(
            <p key={paragraphKey}>
                {paragraph.map((part, n) => (
                    <Fragment key={n}>{n > 0 && <br />}{renderInline(part, renderCode, `p${paragraphKey}l${n}`)}</Fragment>
                ))}
            </p>
        )
    }

    return <div className="md space-y-2.5">{blocks}</div>
}

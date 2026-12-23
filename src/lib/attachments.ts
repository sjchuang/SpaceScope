// Files attached to a question: how much of them fits, and how they are shown to the model.

export type AttachmentKind = 'text' | 'table' | 'document' | 'image' | 'unsupported'

/** What the main process found in a file the user attached */
export interface AttachmentData {
    name: string
    path: string
    size: number
    kind: AttachmentKind
    /** The readable content of text files, spreadsheets and documents */
    text?: string
    /** True when only the first part of the file was read */
    truncated?: boolean
    /** Images: a downscaled JPEG, base64 */
    image?: string
    /** Images: a tiny preview as a data URL */
    thumb?: string
    /** Why the content could not be read */
    problem?: 'unsupported' | 'too-large' | 'unreadable' | 'empty'
}

/** What is remembered of an attachment in the conversation on screen */
export interface AttachmentChip {
    name: string
    size: number
    kind: AttachmentKind
    thumb?: string
}

/** All attachments of one question may use this much of the model's context together */
export const ATTACHMENT_TOKEN_BUDGET = 5000
export const MAX_ATTACHMENTS = 5

/** A rough token count: Latin text packs about four characters into a token, CJK about one */
export function estimateTokens(text: string): number {
    let ascii = 0
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++
    return Math.ceil(ascii / 4 + (text.length - ascii))
}

/** The start of `text` that fits in `tokens`, cut at a line break when one is near */
export function trimToTokens(text: string, tokens: number): { text: string, truncated: boolean } {
    if (estimateTokens(text) <= tokens) return { text, truncated: false }
    let used = 0
    let end = 0
    while (end < text.length) {
        used += text.charCodeAt(end) < 128 ? 0.25 : 1
        if (used > tokens) break
        end++
    }
    const lineBreak = text.lastIndexOf('\n', end)
    if (lineBreak > end * 0.8) end = lineBreak
    return { text: text.slice(0, end), truncated: true }
}

function formatSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes, unit = 0
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
    return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

const KIND_LABEL: Record<AttachmentKind, string> = {
    text: 'text file', table: 'spreadsheet', document: 'document', image: 'image', unsupported: 'file',
}

/**
 * The user's message as the model reads it: the attached files first, then the question.
 * `imageNotes` holds, per image name, what a vision model saw, for models that cannot look themselves.
 */
export function composeMessage(question: string, attachments: AttachmentData[], imageNotes: Map<string, string | null> = new Map()): string {
    if (!attachments.length) return question
    const readable = attachments.filter(a => a.text)
    const share = Math.floor(ATTACHMENT_TOKEN_BUDGET / Math.max(1, readable.length))
    const parts: string[] = []
    for (const attachment of attachments) {
        const header = `${attachment.name} (${KIND_LABEL[attachment.kind]}, ${formatSize(attachment.size)})`
        if (attachment.text) {
            const cut = trimToTokens(attachment.text, share)
            parts.push([
                `<attached-file name="${attachment.name}">`,
                cut.text.trimEnd(),
                '</attached-file>',
                cut.truncated || attachment.truncated ? `(Only the first part of ${header} is shown above. Say so if the answer depends on the rest.)` : `(That was all of ${header}.)`,
            ].join('\n'))
        } else if (attachment.kind === 'image') {
            if (!imageNotes.has(attachment.name)) parts.push(`[Attached image: ${header}. You can see it.]`)
            else if (imageNotes.get(attachment.name)) parts.push(`[Attached image: ${header}. You cannot see it yourself; a vision model describes it as: ${imageNotes.get(attachment.name)}]`)
            else parts.push(`[Attached image: ${header}. No installed model can look at images, so its content is unknown. Tell the user.]`)
        } else {
            parts.push(`[Attached file: ${header}. Its content could not be read (${attachment.problem || 'unsupported'} format). Tell the user you can only see its name and size.]`)
        }
    }
    return `${parts.join('\n\n')}\n\n${question}`
}

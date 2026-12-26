import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
    ArrowUp, Check, FileSpreadsheet, FileText, FileWarning, History, Image as ImageIcon, Loader2, MessagesSquare,
    PanelLeftClose, PanelLeftOpen, Paperclip, Pencil, Search, Square, SquarePen, Trash2, X,
} from 'lucide-react'
import { api } from '../api'
import { useLocale, useT, type StringKey } from '../i18n'
import type { Analysis, ConversationSummary, ExpertMessage, Language, OllamaStatus, ScanStats, TreeNode } from '../types'
import { EXPERT_TOOLS, describeScan, resolveNode, runExpertTool, type ExpertActions, type ToolEnvironment } from '../lib/expertTools'
import { MAX_ATTACHMENTS, composeMessage, type AttachmentChip, type AttachmentData } from '../lib/attachments'
import { pickModel } from '../lib/models'
import { formatBytes } from '../lib/format'
import { loadPanelWidth, panelWidthCss, savePanelWidth } from '../lib/panelWidth'
import { Markdown } from './Markdown'
import { ModelPicker, type ModelPulls } from './ModelPicker'
import { PanelResizer } from './PanelResizer'

export interface ExpertScan {
    root: TreeNode
    stats: ScanStats
    viewRoot: TreeNode
    selected: TreeNode | null
}

interface ExpertChatProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The folder that is open, if any: without one the expert can still talk and read attachments */
    scan: ExpertScan | null
    /** The folder being scanned right now, if a scan is under way: what `scan` holds is then the previous folder */
    scanning: string | null
    analyses: Map<string, Analysis>
    platform: string
    language: Language
    /** Bumped whenever the tree was edited in place */
    treeVersion: number
    /** Bumped when the settings may have changed */
    settingsVersion: number
    ollama: OllamaStatus | null
    pulls: ModelPulls
    /** Show an item of the scan in the chart and the details panel */
    onReveal: (node: TreeNode) => void
    /** What the expert may do in the app on the user's behalf */
    actions: ExpertActions
    onOpenSettings: () => void
}

interface Step {
    tool: string
    target: string
    done: boolean
}

interface Entry {
    id: number
    role: 'user' | 'assistant'
    text: string
    steps: Step[]
    status: 'writing' | 'done' | 'stopped' | 'error'
    thinking: boolean
    problem?: 'ollama-not-running' | 'model-missing' | 'error' | 'empty'
    detail?: string
    attachments?: AttachmentChip[]
}

/** What is stored of a conversation: what was on screen, and what the model has seen */
interface StoredConversation {
    version: 1
    entries: Entry[]
    history: ExpertMessage[]
}

/** The model may look things up this many times before it has to answer */
const MAX_ROUNDS = 8
const MAX_TOOL_RESULT_CHARS = 6000
const NUDGE = 'Now write your answer to my question, using what you have found.'

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path

function AttachmentIcon({ kind, className }: { kind: AttachmentChip['kind'], className: string }) {
    if (kind === 'image') return <ImageIcon className={`${className} text-pink-300`} />
    if (kind === 'table') return <FileSpreadsheet className={`${className} text-emerald-300`} />
    if (kind === 'unsupported') return <FileWarning className={`${className} text-amber-300`} />
    return <FileText className={`${className} text-sky-300`} />
}

/** Said to the model when what is on screen is no longer what it was at the last question */
function placeNote(root: string, viewing: string, selected: string): string {
    const parts = [`[SpaceScope: what is on screen has changed since the last message. The folder open now is ${root}.`]
    if (viewing !== root) parts.push(`The user is looking inside ${viewing}.`)
    if (selected) parts.push(`The user has selected ${selected}.`)
    parts.push('"This folder", "here", "it" and similar words in the question below mean what is on screen now, not a folder discussed earlier. Earlier findings are about other places: look at this one with the tools before answering.]')
    return parts.join(' ')
}

export function ExpertChat(props: ExpertChatProps) {
    const { open, onOpenChange, scan, scanning, analyses, platform, language, treeVersion, settingsVersion, ollama, pulls, onReveal, actions, onOpenSettings } = props
    const t = useT()
    const locale = useLocale()

    const [entries, setEntriesState] = useState<Entry[]>([])
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [modelSetting, setModelSetting] = useState('')
    const [view, setView] = useState<'chat' | 'history'>('chat')
    const [conversations, setConversations] = useState<ConversationSummary[]>([])
    const [conversation, setConversation] = useState<{ id: string, title: string } | null>(null)
    const [filter, setFilter] = useState('')
    const [confirming, setConfirming] = useState<string | null>(null)
    const [renaming, setRenaming] = useState<{ id: string, title: string } | null>(null)
    const [attachments, setAttachments] = useState<AttachmentData[]>([])
    const [reading, setReading] = useState(0)
    const [dragging, setDragging] = useState(false)
    const [width, setWidth] = useState(loadPanelWidth)
    const panelRef = useRef<HTMLElement>(null)

    // What the model has seen so far. Kept apart from what is on screen: it also holds tool results.
    const history = useRef<ExpertMessage[]>([])
    const entriesRef = useRef<Entry[]>([])
    const conversationRef = useRef<{ id: string, title: string } | null>(null)
    const toolsWork = useRef(true)
    const stopped = useRef(false)
    const nextId = useRef(1)
    const listRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const stickToBottom = useRef(true)
    // What the model was last told is on screen; null when that is not known (a conversation opened from the list)
    const toldPlace = useRef<string | null>(null)

    const setEntries = useCallback((change: (entries: Entry[]) => Entry[]) => {
        entriesRef.current = change(entriesRef.current)
        setEntriesState(entriesRef.current)
    }, [])

    const separator = platform === 'win32' ? '\\' : '/'
    const root = scan?.root || null
    const env = useMemo<ToolEnvironment | null>(() => root && ({
        root,
        separator,
        analyses,
        now: Date.now(),
        readText: async (path) => {
            const preview = await api.preview(path)
            return preview.kind === 'text' ? preview.text : preview.kind === 'empty' ? '' : null
        },
        actions,
    }), [root, separator, analyses, treeVersion, actions])
    // A conversation outlives many renders: tools always work with the scan as it is now
    const latestEnv = useRef(env)
    latestEnv.current = env

    const models = ollama?.models || []
    const model = modelSetting || pickModel(models, 'chat')
    const modelInfo = models.find(m => m.name === model)

    useEffect(() => {
        api.getGhostSettings().then(settings => setModelSetting(settings.llmModel)).catch(() => { })
    }, [open, settingsVersion])

    useEffect(() => {
        if (!open) return
        const focus = setTimeout(() => inputRef.current?.focus(), 50)
        return () => clearTimeout(focus)
    }, [open, view])

    useEffect(() => {
        const list = listRef.current
        if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
    }, [entries, open, view])

    const refreshConversations = useCallback(() => {
        api.listConversations().then(setConversations).catch(() => { })
    }, [])

    useEffect(() => { if (open && view === 'history') refreshConversations() }, [open, view, refreshConversations])

    const patchLast = useCallback((change: (entry: Entry) => Entry) => {
        setEntries(current => current.length ? [...current.slice(0, -1), change(current[current.length - 1])] : current)
    }, [setEntries])

    // ----- Keeping conversations ------------------------------------------------------------

    const persist = useCallback(async () => {
        const shown = entriesRef.current
        const first = shown.find(entry => entry.role === 'user')
        if (!first) return
        const current = conversationRef.current
            || { id: newId(), title: (first.text || first.attachments?.[0]?.name || '').replace(/\s+/g, ' ').trim().slice(0, 80) }
        conversationRef.current = current
        setConversation(current)
        const stored: StoredConversation = { version: 1, entries: shown, history: history.current }
        await api.saveConversation({
            id: current.id,
            title: current.title,
            folder: latestEnv.current?.root.path || '',
            model,
            messageCount: shown.length,
            data: JSON.stringify(stored),
        }).catch(() => null)
    }, [model])

    const stop = useCallback(() => {
        stopped.current = true
        api.cancelExpert()
    }, [])

    const startOver = useCallback(() => {
        if (busy) stop()
        history.current = []
        toldPlace.current = null
        conversationRef.current = null
        toolsWork.current = true
        setConversation(null)
        setEntries(() => [])
        setAttachments([])
        setView('chat')
    }, [busy, stop, setEntries])

    const openConversation = useCallback(async (id: string) => {
        if (busy) stop()
        const saved = await api.loadConversation(id).catch(() => null)
        if (!saved) { refreshConversations(); return }
        let stored: StoredConversation
        try { stored = JSON.parse(saved.data) } catch { return }
        // A conversation that was cut off while the expert was writing is shown as stopped
        const shown = (Array.isArray(stored.entries) ? stored.entries : [])
            .map(entry => entry.status === 'writing' ? { ...entry, status: 'stopped' as const, thinking: false } : entry)
        history.current = Array.isArray(stored.history) ? stored.history : []
        toldPlace.current = null
        nextId.current = shown.reduce((max, entry) => Math.max(max, entry.id), 0) + 1
        conversationRef.current = { id: saved.id, title: saved.title }
        toolsWork.current = true
        stickToBottom.current = true
        setConversation(conversationRef.current)
        setEntries(() => shown)
        setAttachments([])
        setView('chat')
    }, [busy, stop, refreshConversations, setEntries])

    const removeConversation = async (id: string) => {
        await api.deleteConversation(id).catch(() => false)
        setConfirming(null)
        if (conversationRef.current?.id === id) startOver()
        setView('history')
        refreshConversations()
    }

    const clearAll = async () => {
        await api.clearConversations().catch(() => 0)
        setConfirming(null)
        startOver()
        setView('history')
        refreshConversations()
    }

    const finishRename = async () => {
        if (!renaming) return
        const title = renaming.title.trim()
        if (title) {
            await api.renameConversation(renaming.id, title).catch(() => false)
            if (conversationRef.current?.id === renaming.id) {
                conversationRef.current = { id: renaming.id, title }
                setConversation(conversationRef.current)
            }
        }
        setRenaming(null)
        refreshConversations()
    }

    // ----- Attachments ----------------------------------------------------------------------

    const attach = useCallback(async (paths: string[]) => {
        const room = MAX_ATTACHMENTS - attachments.length
        const chosen = paths.filter(Boolean).slice(0, Math.max(0, room))
        if (!chosen.length) return
        setReading(count => count + chosen.length)
        for (const path of chosen) {
            try {
                const data = await api.readAttachment(path)
                setAttachments(current => current.some(a => a.path === data.path) || current.length >= MAX_ATTACHMENTS ? current : [...current, data])
            } catch { /* the file simply does not get attached */ }
            setReading(count => count - 1)
        }
        inputRef.current?.focus()
    }, [attachments.length])

    const pickFiles = async () => attach(await api.pickFiles().catch(() => []))

    // ----- Asking ---------------------------------------------------------------------------

    // A turn that broke off must not leave the next question facing a tool call without a result,
    // or a question nobody answered: models then answer the old question instead of the new one
    const settleHistory = (answered: string) => {
        const last = history.current[history.current.length - 1]
        if (last?.role === 'user') history.current.pop()
        else if (last?.role === 'tool' || (last?.role === 'assistant' && last.toolCalls?.length)) {
            if (last.role === 'assistant') history.current.pop()
            history.current.push({ role: 'assistant', content: answered || '(This turn was interrupted before an answer was written.)' })
        }
    }

    const ask = useCallback(async (question: string) => {
        const attached = attachments
        const text = question.trim() || (attached.length ? t('expert.ask.attached') : '')
        if (!text || busy || reading > 0) return
        setBusy(true)
        setDraft('')
        setAttachments([])
        setView('chat')
        stopped.current = false
        stickToBottom.current = true

        const chips: AttachmentChip[] = attached.map(({ name, size, kind, thumb }) => ({ name, size, kind, thumb }))
        setEntries(current => [
            ...current,
            { id: nextId.current++, role: 'user', text, steps: [], status: 'done', thinking: false, ...(chips.length ? { attachments: chips } : {}) },
            { id: nextId.current++, role: 'assistant', text: '', steps: [], status: 'writing', thinking: false },
        ])

        const stopListening = api.onExpertDelta(delta => {
            if (delta.restart) patchLast(entry => ({ ...entry, text: '' }))
            else if (delta.text) patchLast(entry => ({ ...entry, text: entry.text + delta.text, thinking: false }))
            else if (delta.thinking) patchLast(entry => entry.thinking ? entry : { ...entry, thinking: true })
        })

        let answered = ''
        let nudged = false
        let nudgeAt = -1
        let asked = false
        try {
            // Pictures go to the model as they are when it can see; otherwise a vision model describes them
            const pictures = attached.filter(a => a.kind === 'image' && a.image)
            const imageNotes = new Map<string, string | null>()
            if (pictures.length && !modelInfo?.vision) {
                for (const picture of pictures) {
                    patchLast(entry => ({ ...entry, steps: [...entry.steps, { tool: 'look_at_image', target: picture.name, done: false }] }))
                    const seen = await api.describeImage(picture.image!).catch(() => ({ ok: false, text: '' }))
                    imageNotes.set(picture.name, seen.ok && seen.text ? seen.text : null)
                    patchLast(entry => ({ ...entry, steps: entry.steps.map((step, i) => i === entry.steps.length - 1 ? { ...step, done: true } : step) }))
                    if (stopped.current) break
                }
            }
            const images = modelInfo?.vision ? pictures.map(p => p.image!) : []
            // The folder on screen can change in the middle of a conversation. The model reads the
            // conversation before anything else, so the change has to be said there, next to the question.
            const current = scanning ? null : latestEnv.current
            const place = scanning ? `scanning ${scanning}`
                : current && scan ? [current.root.path, scan.viewRoot.path, scan.selected?.path || ''].join('\n')
                    : ''
            const moved = history.current.length > 0 && toldPlace.current !== place
            toldPlace.current = place
            const note = !moved ? ''
                : scanning ? `[SpaceScope: the user is now opening another folder, ${scanning}. Its scan has not finished, so nothing in it can be looked up yet. "This folder" means that one, not a folder discussed earlier.]`
                    : current && scan ? placeNote(current.root.path, scan.viewRoot.path, scan.selected && !scan.selected.aggregate ? scan.selected.path : '')
                        : '[SpaceScope: the user has closed the folder. No folder is open now.]'
            history.current.push({ role: 'user', content: (note ? `${note}\n\n` : '') + composeMessage(text, attached, imageNotes), ...(images.length ? { images } : {}) })
            asked = true
            if (stopped.current) {
                patchLast(entry => ({ ...entry, status: 'stopped', thinking: false }))
                history.current.pop()
                return
            }

            const context = scanning
                ? [
                    `Today is ${new Date().toISOString().slice(0, 10)}. The computer runs ${platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'Linux'}.`,
                    `SpaceScope is scanning ${scanning} right now. Until the scan finishes there is nothing to look at and you have no tools.`,
                    'Say so in one or two sentences and ask the user to ask again when the scan is done. Do not answer about a folder that was open earlier as if it were this one.',
                ].join('\n')
                : current && scan
                ? describeScan({ env: { ...current, now: Date.now() }, platform, skipped: scan.stats.skipped, folders: scan.stats.dirs, viewRoot: scan.viewRoot, selected: scan.selected })
                : [
                    `Today is ${new Date().toISOString().slice(0, 10)}. The computer runs ${platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'Linux'}.`,
                    'No folder is open in SpaceScope right now, so there is no scan to look at and you have no tools.',
                    'Answer from what you know and from the files the user attaches. When a question needs a look at their disk, ask them to open a folder first with "Choose a folder".',
                ].join('\n')

            for (let round = 0; round <= MAX_ROUNDS; round++) {
                // After the last round of lookups the model has to answer with what it has
                const tools = !scanning && latestEnv.current && toolsWork.current && round < MAX_ROUNDS ? EXPERT_TOOLS : []
                const reply = await api.askExpert({ messages: history.current, tools: tools as unknown as unknown[], context, language })

                if (!reply.ok) {
                    if (reply.reason === 'cancelled' || stopped.current) {
                        patchLast(entry => ({ ...entry, status: 'stopped', thinking: false }))
                    } else {
                        patchLast(entry => ({ ...entry, status: 'error', thinking: false, problem: reply.reason as Entry['problem'], detail: reply.message }))
                    }
                    // Keep the conversation consistent for the next question
                    settleHistory(answered)
                    return
                }

                if (reply.toolsUnsupported) toolsWork.current = false

                // Some models stop after thinking, without writing anything. Ask once more, plainly.
                if (!reply.content.trim() && !reply.toolCalls.length && !answered.trim() && !nudged) {
                    nudged = true
                    history.current.push({ role: 'user', content: NUDGE })
                    nudgeAt = history.current.length - 1
                    continue
                }

                answered += reply.content
                history.current.push({ role: 'assistant', content: reply.content, toolCalls: reply.toolCalls })
                if (!reply.toolCalls.length) break

                for (const call of reply.toolCalls) {
                    const paths = call.arguments.paths
                    const target = Array.isArray(paths)
                        // Names are enough here: the confirmation shows the full paths
                        ? paths.slice(0, 3).map(p => baseName(String(p))).join(', ') + (paths.length > 3 ? ` +${paths.length - 3}` : '')
                        : String(call.arguments.path ?? call.arguments.name_contains ?? call.arguments.extension ?? call.arguments.by ?? '')
                    patchLast(entry => ({ ...entry, thinking: false, steps: [...entry.steps, { tool: call.name, target, done: false }] }))
                    const toolEnv = latestEnv.current
                    const result = toolEnv
                        ? await runExpertTool({ ...toolEnv, now: Date.now() }, call.name, call.arguments)
                        : 'No folder is open any more, so nothing can be looked up.'
                    history.current.push({
                        role: 'tool',
                        toolName: call.name,
                        content: result.length > MAX_TOOL_RESULT_CHARS ? `${result.slice(0, MAX_TOOL_RESULT_CHARS)}\n(the rest was cut off)` : result,
                    })
                    patchLast(entry => ({ ...entry, steps: entry.steps.map((step, i) => i === entry.steps.length - 1 ? { ...step, done: true } : step) }))
                    if (stopped.current) break
                }
                if (stopped.current) {
                    patchLast(entry => ({ ...entry, status: 'stopped', thinking: false }))
                    return
                }
            }
            patchLast(entry => entry.text.trim()
                ? { ...entry, status: 'done', thinking: false }
                : { ...entry, status: 'error', thinking: false, problem: 'empty' })
        } catch (error) {
            patchLast(entry => ({ ...entry, status: 'error', thinking: false, problem: 'error', detail: String(error) }))
            if (asked) settleHistory(answered)
        } finally {
            // The reminder was for the model only: it is not part of the conversation
            if (nudgeAt >= 0 && history.current[nudgeAt]?.content === NUDGE) history.current.splice(nudgeAt, 1)
            stopListening()
            setBusy(false)
            await persist()
            setTimeout(() => inputRef.current?.focus(), 0)
        }
    }, [attachments, busy, reading, modelInfo, scan, scanning, platform, language, patchLast, persist, setEntries, t])

    const chooseModel = async (name: string) => {
        setModelSetting(name)
        // Another model may be able to use tools where the last one could not
        toolsWork.current = true
        await api.saveGhostSettings({ llmModel: name }).catch(() => { })
    }

    // A path the expert mentions becomes a link to that item, when it really is in the scan
    const renderCode = useCallback((code: string) => {
        if (!env || code.length < 2 || !/[\\/]/.test(code)) return null
        const node = resolveNode(env, code)
        if (!node) return null
        return (
            <button onClick={() => onReveal(node)} className="md-path" title={t('expert.showItem')} data-testid="expert-path">
                {code}
            </button>
        )
    }, [env, onReveal, t])

    const stepLabel = (step: Step) => {
        return t(`expert.step.${step.tool}` as StringKey, { target: step.target || root?.path || '' }, step.tool)
    }

    const suggestions = scan ? [
        t('expert.ask.space'),
        t('expert.ask.cleanup'),
        t('expert.ask.duplicates'),
        scan.selected && !scan.selected.aggregate ? t('expert.ask.selected', { name: scan.selected.name }) : t('expert.ask.plan'),
    ] : [t('expert.ask.full'), t('expert.ask.backup'), t('expert.ask.downloads')]

    // ----- The list of earlier conversations ------------------------------------------------

    const groups = useMemo(() => {
        const wanted = filter.trim().toLowerCase()
        const startOfToday = new Date().setHours(0, 0, 0, 0)
        const day = 86400000
        const buckets: { label: string, items: ConversationSummary[] }[] = [
            { label: t('expert.history.today'), items: [] },
            { label: t('expert.history.yesterday'), items: [] },
            { label: t('expert.history.week'), items: [] },
            { label: t('expert.history.older'), items: [] },
        ]
        for (const item of conversations) {
            if (wanted && !item.title.toLowerCase().includes(wanted) && !item.folder.toLowerCase().includes(wanted)) continue
            const index = item.updatedAt >= startOfToday ? 0 : item.updatedAt >= startOfToday - day ? 1 : item.updatedAt >= startOfToday - 7 * day ? 2 : 3
            buckets[index].items.push(item)
        }
        return buckets.filter(bucket => bucket.items.length)
    }, [conversations, filter, t])

    const when = (time: number) => {
        const date = new Date(time)
        return date.toDateString() === new Date().toDateString()
            ? date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
            : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
    }

    // ----- Rendering ------------------------------------------------------------------------

    if (!open) {
        return (
            <aside className="w-12 shrink-0 flex flex-col items-center gap-1 border-r border-white/5 bg-[#0b0f1a] py-2" data-testid="expert-rail">
                <button onClick={() => onOpenChange(true)} className="icon-button" title={t('expert.open')} data-testid="open-expert">
                    <PanelLeftOpen className="w-4 h-4" />
                </button>
                <button onClick={() => { startOver(); onOpenChange(true) }} className="icon-button" title={t('expert.newChat')} data-testid="rail-new">
                    <SquarePen className="w-4 h-4" />
                </button>
                <button onClick={() => { setView('history'); onOpenChange(true) }} className="icon-button" title={t('expert.history')} data-testid="rail-history">
                    <History className="w-4 h-4" />
                </button>
                {busy && <Loader2 className="mt-1 w-4 h-4 animate-spin text-violet-300" />}
            </aside>
        )
    }

    const canSend = (draft.trim() || attachments.length > 0) && reading === 0

    return (
        <section
            ref={panelRef}
            style={{ width: panelWidthCss(width) }}
            // Always beside the rest, never over it: the toolbar and the chart stay reachable in a narrow window
            className={`relative shrink-0 flex flex-col border-r border-white/10 bg-[#0c111d] expert-panel ${dragging ? 'is-dragging' : ''}`}
            data-testid="expert"
            onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.stopPropagation()
                if (renaming) setRenaming(null)
                else if (view === 'history') setView('chat')
                else onOpenChange(false)
            }}
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(true) }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
            onDrop={(e) => {
                // A file dropped here is attached to the question; elsewhere in the window it opens a folder
                e.preventDefault()
                e.stopPropagation()
                setDragging(false)
                attach([...e.dataTransfer.files].map(file => (file as File & { path?: string }).path || ''))
            }}
        >
            <PanelResizer panel={panelRef} width={width} onChange={(next) => { setWidth(next); savePanelWidth(next) }} />
            <header className="shrink-0 flex items-center gap-1 px-2 h-12 border-b border-white/5">
                <button
                    onClick={() => setView(view === 'history' ? 'chat' : 'history')}
                    className={`icon-button ${view === 'history' ? '!bg-white/10 !text-white' : ''}`}
                    title={t('expert.history')}
                    data-testid="expert-history"
                >
                    <History className="w-4 h-4" />
                </button>
                <div className="min-w-0 flex-1 px-1.5">
                    <h2 className="truncate text-sm font-semibold text-white leading-tight" data-testid="expert-title">
                        {view === 'history' ? t('expert.history') : conversation?.title || t('expert.title')}
                    </h2>
                    <p className="truncate text-[11px] text-slate-500">
                        {view === 'history' ? t('expert.history.count', { count: conversations.length }) : t('expert.local')}
                    </p>
                </div>
                <button onClick={startOver} className="icon-button" title={t('expert.newChat')} data-testid="expert-new">
                    <SquarePen className="w-4 h-4" />
                </button>
                <button onClick={() => onOpenChange(false)} className="icon-button" title={t('expert.close')} data-testid="expert-close">
                    <PanelLeftClose className="w-4 h-4" />
                </button>
            </header>

            {view === 'history' ? (
                <div className="flex-1 min-h-0 flex flex-col" data-testid="expert-conversations">
                    <div className="shrink-0 p-3">
                        <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 focus-within:border-violet-400/50">
                            <Search className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                            <input
                                value={filter}
                                onChange={(e) => setFilter(e.target.value)}
                                placeholder={t('expert.history.search')}
                                className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder:text-slate-500 outline-none focus-visible:outline-none"
                                data-testid="expert-history-search"
                            />
                        </label>
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
                        {groups.length === 0 && (
                            <p className="px-3 py-8 text-center text-sm text-slate-500" data-testid="expert-history-empty">
                                {conversations.length ? t('expert.history.noMatch') : t('expert.history.empty')}
                            </p>
                        )}
                        {groups.map(group => (
                            <div key={group.label}>
                                <div className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{group.label}</div>
                                {group.items.map(item => (
                                    <div
                                        key={item.id}
                                        className={`conversation-row group ${conversation?.id === item.id ? 'is-current' : ''}`}
                                        data-testid="expert-conversation"
                                    >
                                        {renaming?.id === item.id ? (
                                            <input
                                                autoFocus
                                                value={renaming.title}
                                                onChange={(e) => setRenaming({ id: item.id, title: e.target.value })}
                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); finishRename() } }}
                                                onBlur={finishRename}
                                                className="min-w-0 flex-1 rounded-md border border-violet-400/50 bg-black/30 px-2 py-1 text-sm text-white outline-none focus-visible:outline-none"
                                                data-testid="expert-rename-input"
                                            />
                                        ) : (
                                            <button onClick={() => openConversation(item.id)} className="min-w-0 flex-1 text-left" data-testid="expert-conversation-open">
                                                <span className="block truncate text-sm text-slate-100">{item.title}</span>
                                                <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                                                    {when(item.updatedAt)}{item.folder ? ` · ${baseName(item.folder)}` : ''} · {t('expert.history.messages', { count: item.messageCount })}
                                                </span>
                                            </button>
                                        )}
                                        {confirming === item.id ? (
                                            <span className="flex shrink-0 items-center gap-1">
                                                <button onClick={() => removeConversation(item.id)} className="chip-button is-danger" data-testid="expert-delete-confirm">{t('expert.history.delete')}</button>
                                                <button onClick={() => setConfirming(null)} className="icon-button" title={t('common.cancel')}><X className="w-3.5 h-3.5" /></button>
                                            </span>
                                        ) : renaming?.id !== item.id && (
                                            <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                                                <button onClick={() => setRenaming({ id: item.id, title: item.title })} className="icon-button" title={t('expert.history.rename')} data-testid="expert-rename">
                                                    <Pencil className="w-3.5 h-3.5" />
                                                </button>
                                                <button onClick={() => setConfirming(item.id)} className="icon-button hover:!text-rose-300" title={t('expert.history.delete')} data-testid="expert-delete">
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                    {conversations.length > 0 && (
                        <div className="shrink-0 flex items-center justify-between gap-3 border-t border-white/5 px-3 py-2">
                            <span className="text-[11px] text-slate-500">{t('expert.history.note')}</span>
                            {confirming === 'all' ? (
                                <span className="flex shrink-0 items-center gap-1">
                                    <button onClick={clearAll} className="chip-button is-danger" data-testid="expert-clear-confirm">{t('expert.history.clearConfirm')}</button>
                                    <button onClick={() => setConfirming(null)} className="icon-button" title={t('common.cancel')}><X className="w-3.5 h-3.5" /></button>
                                </span>
                            ) : (
                                <button onClick={() => setConfirming('all')} className="chip-button is-danger shrink-0" data-testid="expert-clear">{t('expert.history.clear')}</button>
                            )}
                        </div>
                    )}
                </div>
            ) : (
                <>
                    <div
                        ref={listRef}
                        className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4"
                        onScroll={(e) => {
                            const list = e.currentTarget
                            stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40
                        }}
                    >
                        {entries.length === 0 && (
                            <div className="pt-4" data-testid="expert-empty">
                                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-2xl border border-violet-400/20 bg-violet-500/15">
                                    <MessagesSquare className="w-5 h-5 text-violet-300" />
                                </div>
                                <p className="text-sm text-slate-300 leading-relaxed">{scan ? t('expert.intro') : t('expert.introNoScan')}</p>
                                <p className="text-xs text-slate-500 mt-2 leading-relaxed">{scan ? t('expert.introNote') : t('expert.introNoteNoScan')}</p>
                                <div className="mt-5 space-y-2">
                                    {suggestions.map(question => (
                                        <button key={question} onClick={() => ask(question)} className="expert-suggestion" data-testid="expert-suggestion">
                                            {question}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {entries.map(entry => entry.role === 'user' ? (
                            <div key={entry.id} className="flex flex-col items-end gap-1.5">
                                {entry.attachments && (
                                    <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
                                        {entry.attachments.map(file => (
                                            <span key={file.name} className="attachment-chip" title={`${file.name} · ${formatBytes(file.size)}`} data-testid="expert-sent-attachment">
                                                {file.thumb ? <img src={file.thumb} alt="" className="h-6 w-6 rounded object-cover" /> : <AttachmentIcon kind={file.kind} className="w-3.5 h-3.5 shrink-0" />}
                                                <span className="truncate">{file.name}</span>
                                            </span>
                                        ))}
                                    </div>
                                )}
                                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-violet-600/90 px-3.5 py-2 text-sm text-white whitespace-pre-wrap break-words" data-testid="expert-question">
                                    {entry.text}
                                </div>
                            </div>
                        ) : (
                            <div key={entry.id} className="text-sm text-slate-200 leading-relaxed" data-testid="expert-answer" data-status={entry.status}>
                                {entry.steps.length > 0 && (
                                    <ul className="mb-2.5 space-y-1">
                                        {entry.steps.map((step, i) => (
                                            <li key={i} className="flex items-center gap-2 text-[11px] text-slate-500" data-testid="expert-step">
                                                {step.done ? <Check className="w-3 h-3 text-emerald-400/80 shrink-0" /> : <Search className="w-3 h-3 shrink-0 animate-pulse" />}
                                                <span className="truncate">{stepLabel(step)}</span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {entry.text && <Markdown text={entry.text} renderCode={renderCode} />}
                                {entry.status === 'writing' && !entry.text && (
                                    <p className="flex items-center gap-2 text-xs text-slate-500">
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        {entry.thinking ? t('expert.thinking') : entry.steps.length ? t('expert.reading') : t('expert.starting')}
                                    </p>
                                )}
                                {entry.status === 'stopped' && <p className="text-xs text-slate-500 mt-1.5">{t('expert.stopped')}</p>}
                                {entry.status === 'error' && (
                                    <div className="mt-1.5 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200" data-testid="expert-problem">
                                        <p>
                                            {entry.problem === 'ollama-not-running' ? t('expert.problem.notRunning')
                                                : entry.problem === 'model-missing' ? t('expert.problem.noModel')
                                                    : entry.problem === 'empty' ? t('expert.problem.empty')
                                                        : t('expert.problem.other', { message: entry.detail || '' })}
                                        </p>
                                        {(entry.problem === 'ollama-not-running' || entry.problem === 'model-missing') && (
                                            <button onClick={onOpenSettings} className="mt-1.5 underline underline-offset-2 hover:text-white">{t('expert.openSettings')}</button>
                                        )}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>

                    <form className="shrink-0 p-3" onSubmit={(e) => { e.preventDefault(); ask(draft) }}>
                        <div className="rounded-2xl border border-white/10 bg-white/[0.04] focus-within:border-violet-400/50">
                            {(attachments.length > 0 || reading > 0) && (
                                <div className="flex flex-wrap gap-1.5 px-3 pt-3" data-testid="expert-attachments">
                                    {attachments.map(file => (
                                        <span
                                            key={file.path}
                                            className={`attachment-chip ${file.problem ? 'is-problem' : ''}`}
                                            title={file.problem ? t(`expert.attach.${file.problem}` as StringKey) : file.truncated ? t('expert.attach.truncated') : `${file.name} · ${formatBytes(file.size)}`}
                                            data-testid="expert-attachment"
                                            data-kind={file.kind}
                                            data-problem={file.problem || ''}
                                        >
                                            {file.thumb ? <img src={file.thumb} alt="" className="h-6 w-6 rounded object-cover" /> : <AttachmentIcon kind={file.kind} className="w-3.5 h-3.5 shrink-0" />}
                                            <span className="truncate">{file.name}</span>
                                            <span className="shrink-0 text-slate-500">{file.problem ? t(`expert.attach.${file.problem}.short` as StringKey) : formatBytes(file.size)}</span>
                                            <button type="button" onClick={() => setAttachments(current => current.filter(a => a !== file))} className="shrink-0 text-slate-500 hover:text-white" title={t('expert.attach.remove')}>
                                                <X className="w-3 h-3" />
                                            </button>
                                        </span>
                                    ))}
                                    {reading > 0 && <span className="attachment-chip"><Loader2 className="w-3.5 h-3.5 animate-spin" />{t('expert.attach.reading')}</span>}
                                </div>
                            )}
                            <textarea
                                ref={inputRef}
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    // Enter sends; Shift+Enter starts a new line. Not while an input method is composing.
                                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                        e.preventDefault()
                                        ask(draft)
                                    }
                                }}
                                rows={Math.min(6, Math.max(2, draft.split('\n').length))}
                                placeholder={scan ? t('expert.placeholder') : t('expert.placeholderNoScan')}
                                className="block w-full resize-none bg-transparent px-3.5 pt-3 text-sm text-white placeholder:text-slate-500 outline-none focus-visible:outline-none max-h-40"
                                data-testid="expert-input"
                            />
                            <div className="flex items-center gap-1.5 px-2 pb-2 pt-1">
                                <button
                                    type="button"
                                    onClick={pickFiles}
                                    disabled={attachments.length >= MAX_ATTACHMENTS}
                                    className="icon-button disabled:opacity-40"
                                    title={t('expert.attach', { count: MAX_ATTACHMENTS })}
                                    data-testid="expert-attach"
                                >
                                    <Paperclip className="w-4 h-4" />
                                </button>
                                <span className="min-w-0 flex-1" />
                                <ModelPicker value={modelSetting} purpose="chat" ollama={ollama} pulls={pulls} onChange={chooseModel} variant="compact" testId="expert-model" />
                                {busy ? (
                                    <button type="button" onClick={stop} className="expert-send !bg-white/10 hover:!bg-white/20" title={t('expert.stop')} data-testid="expert-stop">
                                        <Square className="w-3.5 h-3.5 fill-current" />
                                    </button>
                                ) : (
                                    <button type="submit" disabled={!canSend} className="expert-send" title={t('expert.send')} data-testid="expert-send">
                                        <ArrowUp className="w-4 h-4" />
                                    </button>
                                )}
                            </div>
                        </div>
                        <p className="text-[10px] text-slate-600 mt-1.5 px-1">{t('expert.footer')}</p>
                    </form>
                </>
            )}
            {dragging && (
                <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-violet-400/60 bg-[#0c111d]/85 text-sm text-violet-200">
                    {t('expert.attach.drop')}
                </div>
            )}
        </section>
    )
}

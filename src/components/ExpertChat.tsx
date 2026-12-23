import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, Check, Loader2, MessagesSquare, RotateCcw, Search, Square, X } from 'lucide-react'
import { api } from '../api'
import { useT, type StringKey } from '../i18n'
import type { Analysis, ExpertMessage, Language, ScanStats, TreeNode } from '../types'
import { EXPERT_TOOLS, describeScan, resolveNode, runExpertTool, type ExpertActions, type ToolEnvironment } from '../lib/expertTools'
import { Markdown } from './Markdown'

interface ExpertChatProps {
    open: boolean
    root: TreeNode
    stats: ScanStats
    viewRoot: TreeNode
    selected: TreeNode | null
    analyses: Map<string, Analysis>
    platform: string
    language: Language
    /** Bumped whenever the tree was edited in place */
    treeVersion: number
    onClose: () => void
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
}

/** The model may look things up this many times before it has to answer */
const MAX_ROUNDS = 8
const MAX_TOOL_RESULT_CHARS = 6000
const NUDGE = 'Now write your answer to my question, using what you have found.'

export function ExpertChat(props: ExpertChatProps) {
    const { open, root, stats, viewRoot, selected, analyses, platform, language, treeVersion, onClose, onReveal, actions, onOpenSettings } = props
    const t = useT()

    const [entries, setEntries] = useState<Entry[]>([])
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [model, setModel] = useState('')

    // What the model has seen so far. Kept apart from what is on screen: it also holds tool results.
    const history = useRef<ExpertMessage[]>([])
    const toolsWork = useRef(true)
    const stopped = useRef(false)
    const nextId = useRef(1)
    const listRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const stickToBottom = useRef(true)

    const separator = platform === 'win32' ? '\\' : '/'
    const env = useMemo<ToolEnvironment>(() => ({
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

    useEffect(() => {
        if (!open) return
        api.getGhostSettings().then(settings => setModel(settings.llmModel)).catch(() => setModel(''))
        const focus = setTimeout(() => inputRef.current?.focus(), 50)
        return () => clearTimeout(focus)
    }, [open])

    useEffect(() => {
        const list = listRef.current
        if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
    }, [entries, open])

    const patchLast = useCallback((change: (entry: Entry) => Entry) => {
        setEntries(current => current.length ? [...current.slice(0, -1), change(current[current.length - 1])] : current)
    }, [])

    const ask = useCallback(async (question: string) => {
        const text = question.trim()
        if (!text || busy) return
        setBusy(true)
        setDraft('')
        stopped.current = false
        stickToBottom.current = true

        history.current.push({ role: 'user', content: text })
        setEntries(current => [
            ...current,
            { id: nextId.current++, role: 'user', text, steps: [], status: 'done', thinking: false },
            { id: nextId.current++, role: 'assistant', text: '', steps: [], status: 'writing', thinking: false },
        ])

        const stopListening = api.onExpertDelta(delta => {
            if (delta.text) patchLast(entry => ({ ...entry, text: entry.text + delta.text, thinking: false }))
            else if (delta.thinking) patchLast(entry => entry.thinking ? entry : { ...entry, thinking: true })
        })

        const context = describeScan({ env: { ...env, now: Date.now() }, platform, skipped: stats.skipped, folders: stats.dirs, viewRoot, selected })
        let answered = ''
        let nudged = false
        let nudgeAt = -1
        try {
            for (let round = 0; round <= MAX_ROUNDS; round++) {
                // After the last round of lookups the model has to answer with what it has
                const tools = toolsWork.current && round < MAX_ROUNDS ? EXPERT_TOOLS : []
                const reply = await api.askExpert({ messages: history.current, tools: tools as unknown as unknown[], context, language })

                if (!reply.ok) {
                    if (reply.reason === 'cancelled' || stopped.current) {
                        patchLast(entry => ({ ...entry, status: 'stopped', thinking: false }))
                    } else {
                        patchLast(entry => ({ ...entry, status: 'error', thinking: false, problem: reply.reason as Entry['problem'], detail: reply.message }))
                    }
                    // Keep the conversation consistent for the next question
                    if (answered) history.current.push({ role: 'assistant', content: answered })
                    else history.current.pop()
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
                        ? paths.slice(0, 3).map(p => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p)).join(', ') + (paths.length > 3 ? ` +${paths.length - 3}` : '')
                        : String(call.arguments.path ?? call.arguments.name_contains ?? call.arguments.extension ?? call.arguments.by ?? '')
                    patchLast(entry => ({ ...entry, thinking: false, steps: [...entry.steps, { tool: call.name, target, done: false }] }))
                    const result = await runExpertTool({ ...latestEnv.current, now: Date.now() }, call.name, call.arguments)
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
        } finally {
            // The reminder was for the model only: it is not part of the conversation
            if (nudgeAt >= 0 && history.current[nudgeAt]?.content === NUDGE) history.current.splice(nudgeAt, 1)
            stopListening()
            setBusy(false)
            setTimeout(() => inputRef.current?.focus(), 0)
        }
    }, [busy, env, platform, stats, viewRoot, selected, language, patchLast])

    const stop = () => {
        stopped.current = true
        api.cancelExpert()
    }

    const startOver = () => {
        if (busy) stop()
        history.current = []
        setEntries([])
        inputRef.current?.focus()
    }

    // A path the expert mentions becomes a link to that item, when it really is in the scan
    const renderCode = useCallback((code: string) => {
        if (code.length < 2 || !/[\\/]/.test(code)) return null
        const node = resolveNode(env, code)
        if (!node) return null
        return (
            <button onClick={() => onReveal(node)} className="md-path" title={t('expert.showItem')} data-testid="expert-path">
                {code}
            </button>
        )
    }, [env, onReveal, t])

    const stepLabel = (step: Step) => {
        return t(`expert.step.${step.tool}` as StringKey, { target: step.target || root.path }, step.tool)
    }

    const suggestions = [
        t('expert.ask.space'),
        t('expert.ask.cleanup'),
        t('expert.ask.duplicates'),
        selected && !selected.aggregate ? t('expert.ask.selected', { name: selected.name }) : t('expert.ask.plan'),
    ]

    if (!open) return null

    return (
        <section
            className="absolute inset-y-0 left-0 z-30 w-[min(460px,100%)] flex flex-col border-r border-white/10 bg-[#0c111d]/[0.97] backdrop-blur shadow-2xl shadow-black/60 expert-panel"
            data-testid="expert"
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}
        >
            <header className="shrink-0 flex items-center gap-3 px-4 h-14 border-b border-white/5">
                <div className="w-8 h-8 rounded-xl bg-violet-500/15 border border-violet-400/20 flex items-center justify-center">
                    <MessagesSquare className="w-4 h-4 text-violet-300" />
                </div>
                <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold text-white leading-tight">{t('expert.title')}</h2>
                    <p className="text-[11px] text-slate-500 truncate" data-testid="expert-model">
                        {model ? t('expert.subtitle', { model }) : t('expert.local')}
                    </p>
                </div>
                {entries.length > 0 && (
                    <button onClick={startOver} className="icon-button" title={t('expert.newChat')} data-testid="expert-new">
                        <RotateCcw className="w-4 h-4" />
                    </button>
                )}
                <button onClick={onClose} className="icon-button -mr-1.5" title={t('expert.close')} data-testid="expert-close">
                    <X className="w-4 h-4" />
                </button>
            </header>

            <div
                ref={listRef}
                className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4"
                onScroll={(e) => {
                    const list = e.currentTarget
                    stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40
                }}
            >
                {entries.length === 0 && (
                    <div className="pt-6" data-testid="expert-empty">
                        <p className="text-sm text-slate-300 leading-relaxed">{t('expert.intro')}</p>
                        <p className="text-xs text-slate-500 mt-2 leading-relaxed">{t('expert.introNote')}</p>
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
                    <div key={entry.id} className="flex justify-end">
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

            <form
                className="shrink-0 p-3 border-t border-white/5"
                onSubmit={(e) => { e.preventDefault(); ask(draft) }}
            >
                <div className="flex items-end gap-2 rounded-2xl border border-white/10 bg-white/[0.04] pl-3.5 pr-2 py-2 focus-within:border-violet-400/50">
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
                        rows={Math.min(5, Math.max(1, draft.split('\n').length))}
                        placeholder={t('expert.placeholder')}
                        className="flex-1 resize-none bg-transparent text-sm text-white placeholder:text-slate-500 outline-none focus-visible:outline-none py-1 max-h-32"
                        data-testid="expert-input"
                    />
                    {busy ? (
                        <button type="button" onClick={stop} className="expert-send !bg-white/10 hover:!bg-white/20" title={t('expert.stop')} data-testid="expert-stop">
                            <Square className="w-3.5 h-3.5 fill-current" />
                        </button>
                    ) : (
                        <button type="submit" disabled={!draft.trim()} className="expert-send" title={t('expert.send')} data-testid="expert-send">
                            <ArrowUp className="w-4 h-4" />
                        </button>
                    )}
                </div>
                <p className="text-[10px] text-slate-600 mt-1.5 px-1">{t('expert.footer')}</p>
            </form>
        </section>
    )
}

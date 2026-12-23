import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Brain, Check, ChevronDown, Download, Eye, Sparkles, Wand2, Wrench, X } from 'lucide-react'
import type { OllamaStatus, PullProgress } from '../types'
import { useT } from '../i18n'
import { missingRecommendations, pickModel, recommendationFor, type ModelInfo, type ModelPurpose } from '../lib/models'

export interface ModelPulls {
    /** Downloads in progress or just finished, by model name */
    state: Record<string, PullProgress>
    start: (name: string) => void
    cancel: (name: string) => void
}

interface ModelPickerProps {
    /** The chosen model; empty when the choice is left to the app */
    value: string
    purpose: ModelPurpose
    ollama: OllamaStatus | null
    pulls: ModelPulls
    onChange: (model: string) => void
    /** `field` fills a form row; `compact` is a small button for tight places */
    variant?: 'field' | 'compact'
    testId: string
}

const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`

function Abilities({ model }: { model: Pick<ModelInfo, 'tools' | 'vision' | 'thinking'> }) {
    const t = useT()
    const tags = [
        model.tools && { icon: Wrench, label: t('model.tools'), help: t('model.toolsHelp') },
        model.vision && { icon: Eye, label: t('model.vision'), help: t('model.visionHelp') },
        model.thinking && { icon: Brain, label: t('model.thinking'), help: t('model.thinkingHelp') },
    ].filter(Boolean) as { icon: typeof Wrench, label: string, help: string }[]
    return (
        <span className="flex flex-wrap items-center gap-1">
            {tags.map(tag => (
                <span key={tag.label} className="model-tag" title={tag.help}>
                    <tag.icon className="w-3 h-3" />{tag.label}
                </span>
            ))}
        </span>
    )
}

export function ModelPicker({ value, purpose, ollama, pulls, onChange, variant = 'field', testId }: ModelPickerProps) {
    const t = useT()
    const [open, setOpen] = useState(false)
    const [place, setPlace] = useState<{ left: number, width: number, top?: number, bottom?: number, maxHeight: number } | null>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)

    const installed = ollama?.models || []
    // Only narrow to vision models when Ollama tells us which ones they are
    const candidates = purpose === 'vision' && installed.some(m => m.vision) ? installed.filter(m => m.vision) : installed
    const automatic = pickModel(installed, purpose)
    const current = value || automatic
    const currentInfo = installed.find(m => m.name === current)
    const missing = !!value && !!ollama?.running && !currentInfo
    const suggestions = missingRecommendations(installed, purpose)

    const measure = useCallback(() => {
        const button = buttonRef.current
        if (!button) return
        const box = button.getBoundingClientRect()
        const width = Math.min(Math.max(box.width, 380), window.innerWidth - 16)
        const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8))
        const below = window.innerHeight - box.bottom - 12
        const above = box.top - 12
        // Open towards the side with more room
        if (below >= 320 || below >= above) setPlace({ left, width, top: box.bottom + 6, maxHeight: Math.min(480, below) })
        else setPlace({ left, width, bottom: window.innerHeight - box.top + 6, maxHeight: Math.min(480, above) })
    }, [])

    useLayoutEffect(() => { if (open) measure() }, [open, measure])

    useEffect(() => {
        if (!open) return
        const onPointer = (e: MouseEvent) => {
            const target = e.target as Node
            if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false)
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); buttonRef.current?.focus() }
        }
        window.addEventListener('mousedown', onPointer, true)
        window.addEventListener('keydown', onKey, true)
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return () => {
            window.removeEventListener('mousedown', onPointer, true)
            window.removeEventListener('keydown', onKey, true)
            window.removeEventListener('resize', measure)
            window.removeEventListener('scroll', measure, true)
        }
    }, [open, measure])

    const choose = (model: string) => {
        onChange(model)
        setOpen(false)
        buttonRef.current?.focus()
    }

    const option = (model: string, body: React.ReactNode, selected: boolean) => (
        <button
            key={model || 'auto'}
            type="button"
            role="option"
            aria-selected={selected}
            onClick={() => choose(model)}
            className={`model-option ${selected ? 'is-selected' : ''}`}
            data-testid="model-option"
            data-model={model}
        >
            <span className="min-w-0 flex-1">{body}</span>
            {selected && <Check className="w-4 h-4 shrink-0 text-violet-300" />}
        </button>
    )

    const label = current || (ollama?.running ? t('model.none') : t('model.unknown'))

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className={variant === 'field' ? `model-button ${open ? 'is-open' : ''}` : `model-chip ${open ? 'is-open' : ''}`}
                title={variant === 'compact' ? t('model.choose') : undefined}
                data-testid={testId}
                data-value={value}
                data-model={current}
            >
                {variant === 'field' ? (
                    <>
                        <span className="min-w-0 flex-1 text-left">
                            <span className="flex items-center gap-1.5">
                                {missing && <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-300" />}
                                <span className={`truncate text-sm ${missing ? 'text-amber-200' : 'text-slate-100'}`}>{label}</span>
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                                {missing ? t('settings.notInstalled')
                                    : !value ? t('model.autoShort')
                                        : currentInfo ? gigabytes(currentInfo.size) : ''}
                            </span>
                        </span>
                        <ChevronDown className={`w-4 h-4 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />
                    </>
                ) : (
                    <>
                        {missing ? <AlertTriangle className="w-3 h-3 shrink-0 text-amber-300" /> : !value && <Wand2 className="w-3 h-3 shrink-0 text-violet-300" />}
                        <span className="truncate">{label}</span>
                        <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
                    </>
                )}
            </button>

            {open && place && createPortal(
                <div
                    ref={menuRef}
                    role="listbox"
                    className="model-menu"
                    style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
                    data-testid="model-menu"
                    data-popover
                >
                    {!ollama?.running ? (
                        <p className="px-3 py-4 text-xs text-amber-200">{ollama?.installed ? t('settings.ollamaStopped') : t('settings.ollamaMissing')}</p>
                    ) : (
                        <>
                            {option('', (
                                <>
                                    <span className="flex items-center gap-1.5 text-sm text-slate-100">
                                        <Wand2 className="w-3.5 h-3.5 text-violet-300" />{t('model.auto')}
                                    </span>
                                    <span className="mt-0.5 block text-[11px] text-slate-500">
                                        {automatic ? t('model.autoNow', { model: automatic }) : t('model.autoNone')}
                                    </span>
                                </>
                            ), !value)}

                            {missing && option(value, (
                                <>
                                    <span className="flex items-center gap-1.5 text-sm text-amber-200">
                                        <AlertTriangle className="w-3.5 h-3.5" /><span className="truncate">{value}</span>
                                    </span>
                                    <span className="mt-0.5 block text-[11px] text-amber-200/70">{t('model.missingHelp')}</span>
                                </>
                            ), true)}

                            <div className="model-section">{t('model.installed')}</div>
                            {candidates.length === 0 && <p className="px-3 py-2 text-xs text-slate-500">{t('model.noneInstalled')}</p>}
                            {candidates.map(model => option(model.name, (
                                <>
                                    <span className="flex items-center gap-2">
                                        <span className="truncate text-sm text-slate-100" title={model.name}>{model.name}</span>
                                        {recommendationFor(model.name) && (
                                            <span className="model-tag is-accent"><Sparkles className="w-3 h-3" />{t('model.recommended')}</span>
                                        )}
                                        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-slate-500">{gigabytes(model.size)}</span>
                                    </span>
                                    <span className="mt-1 block"><Abilities model={model} /></span>
                                </>
                            ), value === model.name))}

                            {suggestions.length > 0 && (
                                <>
                                    <div className="model-section">{t('model.suggested')}</div>
                                    {suggestions.map(model => {
                                        const pull = pulls.state[model.name]
                                        const pulling = !!pull && !pull.done
                                        return (
                                            <div key={model.name} className="model-option is-static" data-testid="model-suggestion" data-model={model.name}>
                                                <span className="min-w-0 flex-1">
                                                    <span className="flex items-center gap-2">
                                                        <span className="truncate text-sm text-slate-200">{model.name}</span>
                                                        <span className="model-tag">{t(`model.tier.${model.tier}`)}</span>
                                                        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-slate-500">{model.sizeGb} GB</span>
                                                    </span>
                                                    <span className="mt-1 block"><Abilities model={model} /></span>
                                                    {pulling && (
                                                        <span className="mt-2 block" data-testid="model-pull-progress">
                                                            <span className="block h-1 overflow-hidden rounded-full bg-white/10">
                                                                <span className="block h-full rounded-full bg-violet-400 transition-[width]" style={{ width: `${pull.percent}%` }} />
                                                            </span>
                                                            <span className="mt-1 block text-[11px] text-slate-400">{t('model.pulling', { percent: pull.percent })}</span>
                                                        </span>
                                                    )}
                                                    {pull?.done && pull.error && pull.error !== 'cancelled' && (
                                                        <span className="mt-1 block text-[11px] text-rose-300" data-testid="model-pull-error">{t('model.pullFailed', { message: pull.error })}</span>
                                                    )}
                                                </span>
                                                {pulling ? (
                                                    <button type="button" onClick={() => pulls.cancel(model.name)} className="icon-button shrink-0" title={t('common.cancel')} data-testid="model-pull-cancel">
                                                        <X className="w-4 h-4" />
                                                    </button>
                                                ) : (
                                                    <button type="button" onClick={() => pulls.start(model.name)} className="chip-button shrink-0" title={t('model.pullHelp', { size: model.sizeGb })} data-testid="model-pull">
                                                        <Download className="w-3.5 h-3.5" />{t('model.pull')}
                                                    </button>
                                                )}
                                            </div>
                                        )
                                    })}
                                </>
                            )}
                            <p className="px-3 pb-2 pt-3 text-[11px] leading-relaxed text-slate-500">
                                {purpose === 'chat' ? t('model.footChat') : t('model.footVision')}
                            </p>
                        </>
                    )}
                </div>,
                document.body
            )}
        </>
    )
}

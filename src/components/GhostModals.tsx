import { useMemo, useState } from 'react'
import { Sparkles, Trash2, Square, ArrowUp, ArrowDown } from 'lucide-react'
import type { Analysis, GhostProgress } from '../types'
import { formatBytes, formatShortDate } from '../lib/format'
import { useT, useLocale } from '../i18n'
import { Modal, NodeIcon, ScoreChip } from './ui'

export function GhostProgressModal({ progress, cancelling, onCancel }: { progress: GhostProgress | null, cancelling: boolean, onCancel: () => void }) {
    const t = useT()
    const percent = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0
    const phase = cancelling ? t('ghost.cancelling')
        : !progress || progress.phase === 'preparing' ? t('ghost.preparing')
            : progress.phase === 'looking' ? t('ghost.looking') : t('ghost.judging')

    return (
        <Modal title={<><Sparkles className="w-5 h-5 text-violet-300" />{t('ghost.progressTitle')}</>} width="max-w-md" testId="ghost-progress">
            <div className="p-6">
                <p className="text-sm text-slate-300">{phase}</p>
                <p className="mt-1 h-4 text-xs text-slate-500 font-mono truncate">{progress?.currentFile}</p>
                <div className="mt-4 h-2 rounded-full bg-white/5 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-400 transition-all duration-300" style={{ width: `${percent}%` }} />
                </div>
                <div className="mt-2 flex justify-between text-xs text-slate-500 tabular-nums">
                    <span>{progress ? `${progress.current} / ${progress.total}` : ''}</span>
                    <span>{percent}%</span>
                </div>
                <p className="mt-4 text-xs text-slate-500 leading-relaxed">{t('ghost.progressHelp')}</p>
                <div className="mt-5 flex justify-end">
                    <button onClick={onCancel} disabled={cancelling} className="secondary-button" data-testid="ghost-cancel">
                        <Square className="w-3.5 h-3.5" />{cancelling ? t('ghost.cancelling') : t('common.cancel')}
                    </button>
                </div>
            </div>
        </Modal>
    )
}

type SortField = 'importance' | 'name' | 'size' | 'modifiedAt'

interface GhostResultsModalProps {
    folderName: string
    results: Analysis[]
    onClose: () => void
    onReveal: (path: string) => void
    onTrash: (paths: string[]) => void
}

/** Items at or below this score are pre-selected by "Select suggested" */
const SUGGEST_BELOW = 20

export function GhostResultsModal({ folderName, results, onClose, onReveal, onTrash }: GhostResultsModalProps) {
    const t = useT()
    const locale = useLocale()
    const [sortField, setSortField] = useState<SortField>('importance')
    const [ascending, setAscending] = useState(true)
    const [checked, setChecked] = useState<Set<string>>(new Set())

    const sorted = useMemo(() => {
        const list = [...results].sort((a, b) => {
            const diff = sortField === 'name' ? a.name.localeCompare(b.name) : a[sortField] - b[sortField]
            // Biggest first among equally unimportant items: that is where the space is
            return diff || b.size - a.size
        })
        return ascending ? list : list.reverse()
    }, [results, sortField, ascending])

    const suggested = results.filter(r => r.importance <= SUGGEST_BELOW)
    const selectedBytes = results.filter(r => checked.has(r.path)).reduce((sum, r) => sum + r.size, 0)

    const toggle = (path: string) => {
        const next = new Set(checked)
        next.has(path) ? next.delete(path) : next.add(path)
        setChecked(next)
    }

    const sortBy = (field: SortField) => {
        if (field === sortField) setAscending(!ascending)
        else { setSortField(field); setAscending(field === 'importance' || field === 'name') }
    }

    const header = (field: SortField, label: string, className: string) => (
        <button onClick={() => sortBy(field)} className={`flex items-center gap-1 hover:text-white transition-colors ${className}`}>
            {label}
            {sortField === field && (ascending ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
        </button>
    )

    return (
        <Modal
            title={<><Sparkles className="w-5 h-5 text-violet-300" />{t('ghost.resultsTitle')}</>}
            subtitle={t('ghost.resultsSubtitle', { count: results.length, folder: folderName })}
            onClose={onClose}
            width="max-w-5xl"
            testId="ghost-results"
            footer={
                <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <button onClick={() => setChecked(new Set(suggested.map(r => r.path)))} disabled={suggested.length === 0} className="secondary-button text-xs" data-testid="select-suggested">
                            {t('ghost.selectSuggested', { count: suggested.length })}
                        </button>
                        {checked.size > 0 && (
                            <button onClick={() => setChecked(new Set())} className="text-xs text-slate-400 hover:text-white">{t('ghost.clearSelection')}</button>
                        )}
                    </div>
                    <button
                        onClick={() => onTrash([...checked])}
                        disabled={checked.size === 0}
                        className="primary-button !bg-rose-600 hover:!bg-rose-500 disabled:!bg-slate-700 text-sm"
                        data-testid="trash-selected"
                    >
                        <Trash2 className="w-4 h-4" />
                        {checked.size === 0 ? t('ghost.trashNone') : t('ghost.trashSelected', { count: checked.size, size: formatBytes(selectedBytes) })}
                    </button>
                </div>
            }
        >
            <div className="sticky top-0 z-10 grid grid-cols-[2rem_minmax(0,2.2fr)_4.5rem_5.5rem_6.5rem_minmax(0,3fr)] gap-3 px-6 py-2.5 bg-[#0e1422] border-b border-white/5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <span />
                {header('name', t('ghost.colName'), '')}
                {header('importance', t('ghost.score'), '')}
                {header('size', t('ghost.colSize'), 'justify-end')}
                {header('modifiedAt', t('ghost.colModified'), '')}
                <span>{t('ghost.colSummary')}</span>
            </div>
            {sorted.map(item => (
                <div
                    key={item.path}
                    className={`grid grid-cols-[2rem_minmax(0,2.2fr)_4.5rem_5.5rem_6.5rem_minmax(0,3fr)] gap-3 px-6 py-3 border-b border-white/5 items-start hover:bg-white/[0.03] ${checked.has(item.path) ? 'bg-rose-500/[0.06]' : ''}`}
                    data-testid="ghost-row"
                >
                    <input type="checkbox" checked={checked.has(item.path)} onChange={() => toggle(item.path)} className="mt-1 w-4 h-4 accent-rose-500 cursor-pointer" aria-label={item.name} />
                    <button onClick={() => onReveal(item.path)} className="flex items-start gap-2 text-left min-w-0 group" title={item.path}>
                        <span className="mt-0.5"><NodeIcon node={item} /></span>
                        <span className="text-sm text-slate-200 break-all group-hover:text-violet-200">{item.name}</span>
                    </button>
                    <div className="flex flex-col items-start gap-1">
                        <ScoreChip score={item.importance} />
                        <span className="text-[10px] text-slate-500">{t(`category.${item.category}` as 'category.unknown', undefined, item.category)}</span>
                    </div>
                    <span className="text-sm text-slate-300 tabular-nums text-right">{formatBytes(item.size)}</span>
                    <span className="text-xs text-slate-400 mt-0.5">{formatShortDate(item.modifiedAt, locale)}</span>
                    <span className="text-xs text-slate-300 leading-relaxed">{item.summary}</span>
                </div>
            ))}
        </Modal>
    )
}

import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, FolderSearch, Trash2, Copy, ZoomIn, ChevronLeft, Sparkles } from 'lucide-react'
import type { Analysis, PreviewResult, TreeNode } from '../types'
import { api } from '../api'
import { formatBytes, formatDate, formatNumber, formatPercent, previewKind, toFileUrl } from '../lib/format'
import { largestFiles } from '../lib/tree'
import { useT, useLocale } from '../i18n'
import { NodeIcon, ScoreChip, useToast } from './ui'

interface DetailsPanelProps {
    /** Item whose details are shown: the selection, or the folder in the centre of the chart */
    node: TreeNode
    /** Folder currently shown by the chart */
    viewRoot: TreeNode
    /** Top of the scanned tree */
    scanRoot: TreeNode
    parentOf: (node: TreeNode) => TreeNode | null
    selected: TreeNode | null
    analyses: Map<string, Analysis>
    ghostAvailable: boolean
    treeVersion: number
    platform: string
    onSelect: (node: TreeNode | null) => void
    onZoom: (node: TreeNode) => void
    onTrash: (nodes: TreeNode[]) => void
    onAnalyze: (node: TreeNode) => void
    onHover: (node: TreeNode | null) => void
}

const PAGE_SIZE = 200

function Preview({ node }: { node: TreeNode }) {
    const t = useT()
    const kind = previewKind(node.name)
    const [text, setText] = useState<PreviewResult | null>(null)
    const [failed, setFailed] = useState(false)

    useEffect(() => {
        setText(null)
        setFailed(false)
        if (kind !== 'text') return
        let current = true
        api.preview(node.path).then(result => { if (current) setText(result) }).catch(() => { })
        return () => { current = false }
    }, [node.path, kind])

    if (kind === 'image' && !failed) {
        return <img src={toFileUrl(node.path)} alt="" className="max-h-52 max-w-full mx-auto rounded-lg object-contain" onError={() => setFailed(true)} />
    }
    if (kind === 'video' && !failed) {
        return <video controls src={toFileUrl(node.path)} className="max-h-52 w-full rounded-lg bg-black" onError={() => setFailed(true)} />
    }
    if (kind === 'audio' && !failed) {
        return <audio controls src={toFileUrl(node.path)} className="w-full" onError={() => setFailed(true)} />
    }
    if (text?.kind === 'text') {
        return (
            <pre className="text-[11px] leading-relaxed text-slate-300 font-mono overflow-auto max-h-52 bg-black/30 p-3 rounded-lg border border-white/5 whitespace-pre-wrap break-all select-text">
                {text.text}{text.truncated ? '\n…' : ''}
            </pre>
        )
    }
    if (text?.kind === 'empty') return <p className="text-xs text-slate-500">{t('details.emptyFile')}</p>
    if (text?.kind === 'binary' || failed) return <p className="text-xs text-slate-500">{t('details.noPreview')}</p>
    return null
}

export function DetailsPanel(props: DetailsPanelProps) {
    const { node, viewRoot, scanRoot, parentOf, selected, analyses, ghostAvailable, treeVersion, platform, onSelect, onZoom, onTrash, onAnalyze, onHover } = props
    const t = useT()
    const locale = useLocale()
    const toast = useToast()
    const [tab, setTab] = useState<'contents' | 'largest'>('contents')
    const [limit, setLimit] = useState(PAGE_SIZE)

    useEffect(() => setLimit(PAGE_SIZE), [node.path, tab])

    const isDirectory = node.type === 'directory'
    const analysis = analyses.get(node.path)
    const isPlaceholder = !!node.aggregate
    const canAct = !isPlaceholder
    const canTrash = canAct && node !== scanRoot
    const parent = parentOf(node)

    const largest = useMemo(
        () => (tab === 'largest' ? largestFiles(viewRoot, 100) : []),
        [tab, viewRoot, treeVersion]
    )
    // The list always shows the folder in the centre of the chart, so it stays put while items
    // are selected and a double-click reliably lands on the same row twice.
    const rows = tab === 'largest' ? largest : viewRoot.children || []
    const rowBase = viewRoot.size
    const revealLabel = platform === 'darwin' ? t('action.revealMac') : platform === 'win32' ? t('action.revealWin') : t('action.reveal')

    const copyPath = async () => {
        await api.copyText(node.path)
        toast('success', t('toast.copied'))
    }

    const open = async () => {
        const result = await api.open(node.path)
        if (!result.ok) toast('error', t('toast.openFailed', { message: result.message }))
    }

    return (
        <aside className="w-[380px] shrink-0 border-l border-white/5 bg-[#0b101c] flex flex-col min-h-0" data-testid="details">
            <div className="flex items-center gap-1 px-3 pt-3">
                <button onClick={() => setTab('contents')} className={`tab-button ${tab === 'contents' ? 'is-active' : ''}`}>{t('details.contents')}</button>
                <button onClick={() => setTab('largest')} className={`tab-button ${tab === 'largest' ? 'is-active' : ''}`} data-testid="tab-largest">{t('details.largest')}</button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2" data-testid="item-list">
                {rows.length === 0 && (
                    <p className="text-sm text-slate-500 text-center py-8">
                        {t('details.nothing')}
                    </p>
                )}
                {rows.slice(0, limit).map(child => {
                    const score = analyses.get(child.path)?.importance
                    return (
                        <button
                            key={child.path}
                            onClick={() => onSelect(child)}
                            onDoubleClick={() => { if (child.type === 'directory') onZoom(child) }}
                            onMouseEnter={() => onHover(child)}
                            onMouseLeave={() => onHover(null)}
                            className={`item-row ${selected === child ? 'is-selected' : ''}`}
                            data-testid="item-row"
                            title={tab === 'largest' ? child.path : undefined}
                        >
                            <NodeIcon node={child} />
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                    <span className="text-sm text-slate-200 truncate flex-1 text-left">
                                        {child.aggregate ? t('chart.others', { count: child.aggregate }) : child.name}
                                    </span>
                                    {score !== undefined && <ScoreChip score={score} title={analyses.get(child.path)?.summary} />}
                                    <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap">{formatBytes(child.size)}</span>
                                </div>
                                <div className="mt-1.5 h-1 rounded-full bg-white/5 overflow-hidden">
                                    <div className="h-full rounded-full bg-violet-400/70" style={{ width: `${Math.min(100, (child.size / (rowBase || 1)) * 100)}%` }} />
                                </div>
                            </div>
                        </button>
                    )
                })}
                {rows.length > limit && (
                    <button onClick={() => setLimit(limit + PAGE_SIZE)} className="w-full py-3 text-xs text-violet-300 hover:text-violet-200">
                        {t('details.showMore', { count: formatNumber(rows.length - limit, locale) })}
                    </button>
                )}
            </div>
            {/* Below the list and always the same height: if it grew with the selection, the rows
                would move away from under the pointer and the second click of a double-click would miss. */}
            <div className="shrink-0 h-[min(54%,420px)] overflow-y-auto border-t border-white/5 bg-[#0d1322]">
            <div className="p-5">
                <div className="flex items-start gap-3">
                    {selected && parent && (
                        <button onClick={() => onSelect(parent === viewRoot ? null : parent)} className="icon-button -ml-2 -mt-1" title={t('details.parent')}>
                            <ChevronLeft className="w-5 h-5" />
                        </button>
                    )}
                    <div className="mt-0.5 p-2 rounded-lg bg-white/5"><NodeIcon node={node} className="w-5 h-5" /></div>
                    <div className="min-w-0 flex-1">
                        <h2 className="text-base font-semibold text-white break-all line-clamp-2" title={node.name} data-testid="details-name">
                            {isPlaceholder ? t('chart.others', { count: node.aggregate! }) : node.name}
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                            {isPlaceholder ? t('details.placeholder') : isDirectory
                                ? t('details.folderSummary', { files: formatNumber(node.fileCount || 0, locale), items: formatNumber(node.children?.length || 0, locale) })
                                : t('details.file')}
                        </p>
                    </div>
                </div>

                <div className="mt-4 flex items-baseline gap-3">
                    <span className="text-3xl font-semibold text-white tabular-nums tracking-tight" data-testid="details-size">{formatBytes(node.size)}</span>
                    {node !== scanRoot && (
                        <span className="text-sm text-slate-400 tabular-nums">{t('details.ofTotal', { percent: formatPercent(node.size, scanRoot.size) })}</span>
                    )}
                </div>

                {canAct && (
                    <div className="mt-4 flex flex-wrap gap-2">
                        {isDirectory && node !== viewRoot && (
                            <button onClick={() => onZoom(node)} className="chip-button" data-testid="action-zoom"><ZoomIn className="w-3.5 h-3.5" />{t('action.zoom')}</button>
                        )}
                        <button onClick={open} className="chip-button"><ExternalLink className="w-3.5 h-3.5" />{t('action.open')}</button>
                        <button onClick={() => api.reveal(node.path)} className="chip-button"><FolderSearch className="w-3.5 h-3.5" />{revealLabel}</button>
                        <button onClick={copyPath} className="chip-button"><Copy className="w-3.5 h-3.5" />{t('action.copyPath')}</button>
                        {canTrash && (
                            <button onClick={() => onTrash([node])} className="chip-button is-danger" data-testid="action-trash"><Trash2 className="w-3.5 h-3.5" />{t('action.trash')}</button>
                        )}
                    </div>
                )}

                {!isPlaceholder && (
                    <dl className="mt-4 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                        <dt className="text-slate-500 whitespace-nowrap">{t('details.path')}</dt>
                        <dd className="text-slate-300 font-mono break-all select-text">{node.path}</dd>
                        <dt className="text-slate-500 whitespace-nowrap">{t('details.modified')}</dt>
                        <dd className="text-slate-300">{formatDate(node.modifiedAt, locale)}</dd>
                        <dt className="text-slate-500 whitespace-nowrap">{t('details.created')}</dt>
                        <dd className="text-slate-300">{formatDate(node.createdAt, locale)}</dd>
                    </dl>
                )}

                {analysis && (
                    <div className="mt-4 rounded-xl border border-white/5 bg-white/[0.03] p-3" data-testid="details-analysis">
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                            <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                            {t('ghost.assessment')}
                            <ScoreChip score={analysis.importance} />
                            <span className="text-slate-500">{t(`category.${analysis.category}` as 'category.unknown', undefined, analysis.category)}</span>
                        </div>
                        <p className="mt-1.5 text-xs text-slate-300 leading-relaxed">{analysis.summary}</p>
                    </div>
                )}

                {ghostAvailable && isDirectory && canAct && (
                    <button onClick={() => onAnalyze(node)} className="secondary-button w-full mt-4 justify-center" data-testid="action-analyze">
                        <Sparkles className="w-4 h-4 text-violet-300" />
                        {t('ghost.analyze')}
                    </button>
                )}
            </div>

            {!isDirectory && canAct && (
                <div className="px-5 pb-5 empty:hidden"><Preview node={node} /></div>
            )}
            </div>

        </aside>
    )
}

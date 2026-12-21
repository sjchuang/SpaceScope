import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { arc as d3arc } from 'd3'
import type { TreeNode } from '../types'
import { formatBytes, formatPercent } from '../lib/format'
import { useT } from '../i18n'

export interface SunburstProps {
    /** Folder shown in the centre */
    root: TreeNode
    canGoUp: boolean
    selectedPath: string | null
    /** When set, arcs are coloured by importance score instead of by branch */
    importance: Map<string, number> | null
    onHover: (node: TreeNode | null) => void
    onSelect: (node: TreeNode | null) => void
    /** Double-click on a folder */
    onZoom: (node: TreeNode) => void
    onGoUp: () => void
}

interface Arc {
    key: string
    node: TreeNode | null
    /** Number of items merged into an "everything else" arc */
    others: number
    size: number
    depth: number
    start: number
    end: number
    branch: number
    /** Key of the arc one ring further in, if any */
    parentKey: string | null
}

const MAX_DEPTH = 5
/** Arcs narrower than this (in radians) are merged into one neutral arc per folder */
const MIN_ANGLE = 0.012
const TAU = Math.PI * 2

// One hue per top-level item; deeper rings get lighter shades of their branch
const BRANCH_HUES = [262, 326, 32, 158, 192, 226, 348, 84, 206, 14, 284, 48]

function branchColor(branch: number, depth: number, isFile: boolean): string {
    const hue = BRANCH_HUES[branch % BRANCH_HUES.length]
    const saturation = (isFile ? 52 : 70) - (depth - 1) * 4
    const lightness = 56 + (depth - 1) * 4.5
    return `hsl(${hue} ${saturation}% ${lightness}%)`
}

/** 0 = red (safe to delete), 50 = amber, 100 = green (keep) */
export function importanceColor(score: number): string {
    const hue = Math.max(0, Math.min(100, score)) * 1.5 // 0 -> 0 (red), 100 -> 150 (green)
    return `hsl(${hue} 72% 52%)`
}

function layout(root: TreeNode): Arc[] {
    const arcs: Arc[] = []
    const visit = (node: TreeNode, start: number, end: number, depth: number, branch: number, parentKey: string | null = null) => {
        if (!node.children?.length || depth >= MAX_DEPTH || node.size <= 0) return
        const span = end - start
        let angle = start
        let index = 0
        for (; index < node.children.length; index++) {
            const child = node.children[index]
            const width = span * (child.size / node.size)
            // Children are sorted by size, so everything after this one is smaller still
            if (width < MIN_ANGLE) break
            const childBranch = depth === 0 ? index : branch
            arcs.push({
                key: child.path, node: child, others: 0, size: child.size,
                depth: depth + 1, start: angle, end: angle + width, branch: childBranch, parentKey,
            })
            visit(child, angle, angle + width, depth + 1, childBranch, child.path)
            angle += width
        }
        const rest = node.children.length - index
        if (rest > 0 && end - angle > 0.002) {
            let size = 0
            for (let i = index; i < node.children.length; i++) size += node.children[i].size
            arcs.push({
                key: `${node.path}::others`, node: null, others: rest, size,
                depth: depth + 1, start: angle, end, branch, parentKey,
            })
        }
    }
    visit(root, 0, TAU, 0, 0)
    return arcs
}

interface ArcsProps {
    arcs: Arc[]
    radius: number
    hole: number
    selectedPath: string | null
    importance: Map<string, number> | null
    onEnter: (arc: Arc) => void
    onLeave: () => void
    onClick: (arc: Arc) => void
    onDoubleClick: (arc: Arc) => void
}

// Memoised: moving the mouse updates the tooltip many times a second and must not redraw every arc
const Arcs = memo(function Arcs({ arcs, radius, hole, selectedPath, importance, onEnter, onLeave, onClick, onDoubleClick }: ArcsProps) {
    const path = useMemo(() => {
        // Use as many rings as the data has (at least three, so shallow folders do not turn into
        // one fat ring), and make inner rings wider than outer ones: the first levels matter most.
        const depth = Math.max(3, arcs.reduce((max, a) => Math.max(max, a.depth), 0))
        const edge = (level: number) => hole + (radius - hole) * Math.pow(level / depth, 0.72)
        return d3arc<Arc>()
            .startAngle(a => a.start)
            .endAngle(a => a.end)
            .innerRadius(a => edge(a.depth - 1) + 1.5)
            .outerRadius(a => edge(a.depth) - 1.5)
            .padAngle(a => Math.min(0.006, (a.end - a.start) / 4))
            .padRadius(radius * 0.6)
            .cornerRadius(3)
    }, [arcs, radius, hole])

    // What is inside a rated folder takes the folder's colour, a little fainter, unless it has
    // a rating of its own. Parents come before their children in `arcs`, so one pass is enough.
    const inherited = useMemo(() => {
        const scores = new Map<string, { score: number, own: boolean }>()
        if (!importance) return scores
        for (const a of arcs) {
            const own = a.node ? importance.get(a.node.path) : undefined
            const fromParent = a.parentKey ? scores.get(a.parentKey) : undefined
            if (own !== undefined) scores.set(a.key, { score: own, own: true })
            else if (fromParent) scores.set(a.key, { score: fromParent.score, own: false })
        }
        return scores
    }, [arcs, importance])

    return (
        <g>
            {arcs.map(a => {
                let fill: string
                let opacity = 1
                if (importance) {
                    const rating = inherited.get(a.key)
                    fill = rating ? importanceColor(rating.score) : '#2b3548'
                    if (rating && !rating.own) opacity = 0.5
                } else if (!a.node) fill = '#263043'
                else fill = branchColor(a.branch, a.depth, a.node.type === 'file')
                const selected = !!a.node && a.node.path === selectedPath
                return (
                    <path
                        key={a.key}
                        d={path(a) || undefined}
                        fill={fill}
                        fillOpacity={opacity}
                        className={`sunburst-arc${selected ? ' is-selected' : ''}${a.node ? '' : ' is-others'}`}
                        data-path={a.node?.path}
                        onMouseEnter={() => onEnter(a)}
                        onMouseLeave={onLeave}
                        onClick={(e) => { e.stopPropagation(); onClick(a) }}
                        onDoubleClick={(e) => { e.stopPropagation(); onDoubleClick(a) }}
                    />
                )
            })}
        </g>
    )
})

export function Sunburst({ root, canGoUp, selectedPath, importance, onHover, onSelect, onZoom, onGoUp }: SunburstProps) {
    const t = useT()
    const containerRef = useRef<HTMLDivElement>(null)
    const tooltipRef = useRef<HTMLDivElement>(null)
    const [box, setBox] = useState({ width: 0, height: 0 })
    const [hovered, setHovered] = useState<Arc | null>(null)

    useEffect(() => {
        const element = containerRef.current
        if (!element) return
        const observer = new ResizeObserver(([entry]) => {
            setBox({ width: entry.contentRect.width, height: entry.contentRect.height })
        })
        observer.observe(element)
        return () => observer.disconnect()
    }, [])

    // The tree is edited in place when items are deleted, so the layout also depends on its size
    const arcs = useMemo(() => layout(root), [root, root.size, root.children?.length])

    const radius = Math.max(60, Math.min(box.width, box.height) / 2 - 12)
    const hole = radius * 0.24

    // Stable callbacks keep <Arcs> from re-rendering while the tooltip follows the mouse
    const handlers = useRef({ onHover, onSelect, onZoom })
    handlers.current = { onHover, onSelect, onZoom }
    const stable = useMemo(() => ({
        enter: (a: Arc) => { setHovered(a); handlers.current.onHover(a.node) },
        leave: () => { setHovered(null); handlers.current.onHover(null) },
        click: (a: Arc) => { if (a.node) handlers.current.onSelect(a.node) },
        doubleClick: (a: Arc) => { if (a.node?.type === 'directory') handlers.current.onZoom(a.node) },
    }), [])

    const moveTooltip = (event: React.MouseEvent) => {
        const tooltip = tooltipRef.current
        const container = containerRef.current
        if (!tooltip || !container) return
        const bounds = container.getBoundingClientRect()
        const x = event.clientX - bounds.left
        const y = event.clientY - bounds.top
        // Keep the tooltip inside the chart area
        const left = x + 16 + tooltip.offsetWidth > bounds.width ? x - tooltip.offsetWidth - 12 : x + 16
        const top = Math.min(Math.max(8, y + 16), bounds.height - tooltip.offsetHeight - 8)
        tooltip.style.transform = `translate(${Math.max(8, left)}px, ${top}px)`
    }

    const empty = !root.children?.length || root.size === 0

    return (
        <div ref={containerRef} className="relative w-full h-full select-none" onMouseMove={moveTooltip} onClick={() => onSelect(null)}>
            {box.width > 0 && (
                <svg width={box.width} height={box.height} role="img" aria-label={root.name}>
                    <g transform={`translate(${box.width / 2}, ${box.height / 2})`}>
                    <g key={root.path} className="sunburst-enter">
                        {!empty && (
                            <Arcs
                                arcs={arcs} radius={radius} hole={hole}
                                selectedPath={selectedPath} importance={importance}
                                onEnter={stable.enter} onLeave={stable.leave}
                                onClick={stable.click} onDoubleClick={stable.doubleClick}
                            />
                        )}
                        {empty && (
                            <circle r={radius * 0.62} fill="none" stroke="#1e293b" strokeWidth={radius * 0.3} strokeDasharray="4 10" />
                        )}
                        <circle
                            r={hole - 4}
                            className={`sunburst-centre${canGoUp ? ' can-go-up' : ''}`}
                            onClick={(e) => { e.stopPropagation(); if (canGoUp) onGoUp() }}
                        >
                            {canGoUp && <title>{t('chart.goUp')}</title>}
                        </circle>
                    </g>
                    </g>
                </svg>
            )}

            {/* Centre label: drawn as HTML so long names can be truncated properly */}
            {box.width > 0 && (
                <div
                    className="absolute pointer-events-none flex flex-col items-center justify-center text-center px-3"
                    style={{
                        left: box.width / 2 - hole + 10, top: box.height / 2 - hole + 10,
                        width: (hole - 10) * 2, height: (hole - 10) * 2,
                    }}
                >
                    {canGoUp && <div className="text-[10px] text-slate-500 leading-none mb-1">▲</div>}
                    <div className="text-[11px] text-slate-400 truncate max-w-full">{root.name}</div>
                    <div className="text-lg font-semibold text-white tabular-nums leading-tight">{formatBytes(root.size)}</div>
                    {empty && <div className="text-[11px] text-slate-500 mt-0.5">{t('chart.empty')}</div>}
                </div>
            )}

            <div
                ref={tooltipRef}
                className={`absolute left-0 top-0 z-30 pointer-events-none max-w-xs rounded-lg border border-white/10 bg-slate-950/95 px-3 py-2 shadow-xl transition-opacity duration-100 ${hovered ? 'opacity-100' : 'opacity-0'}`}
            >
                {hovered && (
                    <>
                        <div className="text-sm font-medium text-white break-all line-clamp-2">
                            {hovered.node ? hovered.node.name : t('chart.others', { count: hovered.others })}
                        </div>
                        <div className="text-xs text-slate-400 tabular-nums mt-0.5">
                            {formatBytes(hovered.size)} · {formatPercent(hovered.size, root.size)}
                            {hovered.node && importance?.has(hovered.node.path) && (
                                <span className="ml-2" style={{ color: importanceColor(importance.get(hovered.node.path)!) }}>
                                    {t('ghost.score')} {importance.get(hovered.node.path)}
                                </span>
                            )}
                        </div>
                        {hovered.node?.type === 'directory' && (
                            <div className="text-[11px] text-slate-500 mt-1">{t('chart.zoomHint')}</div>
                        )}
                    </>
                )}
            </div>
        </div>
    )
}

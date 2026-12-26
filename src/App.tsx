import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Settings, RefreshCw, FolderOpen, Home, ChevronRight, Palette, Trash2, AlertTriangle } from 'lucide-react'
import type { ExpertActions, TrashOutcome } from './lib/expertTools'
import { riskOf } from './lib/deletionRisk'
import type { Analysis, AppInfo, GhostProgress, Language, OllamaStatus, Preferences, PullProgress, ScanProgress, ScanStats, TreeNode, UpdateInfo } from './types'
import { api } from './api'
import { I18nProvider, resolveLanguage, useT, useLocale } from './i18n'
import { buildParentMap, findByPath, isInside, pathTo, removeNodes, type ParentMap } from './lib/tree'
import { formatBytes, formatDuration, formatNumber } from './lib/format'
import { Sunburst } from './components/Sunburst'
import { Welcome, ScanOverlay } from './components/Welcome'
import { DetailsPanel } from './components/DetailsPanel'
import { SettingsModal } from './components/SettingsModal'
import { UpdateControl } from './components/UpdateControl'
import { ExpertChat } from './components/ExpertChat'
import type { ModelPulls } from './components/ModelPicker'
import { GhostProgressModal, GhostResultsModal } from './components/GhostModals'
import { Modal, ToastProvider, useToast } from './components/ui'
import iconUrl from '../assets/icon.svg'

interface Tree { root: TreeNode, parents: ParentMap, stats: ScanStats }

export default function App() {
    const [info, setInfo] = useState<AppInfo | null>(null)
    const [preferences, setPreferences] = useState<Preferences>({ language: 'auto', ghostEnabled: null })

    useEffect(() => {
        api.getInfo().then(result => {
            setInfo(result)
            setPreferences(result.preferences)
        })
    }, [])

    const language: Language = resolveLanguage(preferences.language, info?.locale || navigator.language)

    useEffect(() => { document.documentElement.lang = language }, [language])

    const updatePreferences = useCallback(async (changes: Partial<Preferences>) => {
        setPreferences(current => ({ ...current, ...changes }))
        setPreferences(await api.setPreferences(changes))
    }, [])

    return (
        <I18nProvider language={language}>
            <ToastProvider>
                {info && <Shell info={info} preferences={preferences} language={language} onPreferences={updatePreferences} />}
            </ToastProvider>
        </I18nProvider>
    )
}

interface ShellProps {
    info: AppInfo
    preferences: Preferences
    language: Language
    onPreferences: (changes: Partial<Preferences>) => void
}

function Shell({ info, preferences, language, onPreferences }: ShellProps) {
    const t = useT()
    const locale = useLocale()
    const toast = useToast()

    const [view, setView] = useState<'welcome' | 'scanning' | 'explore'>('welcome')
    const [scanPath, setScanPath] = useState('')
    const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null)
    const [tree, setTree] = useState<Tree | null>(null)
    // The tree is edited in place after deletions; this counter tells React that it changed
    const [treeVersion, setTreeVersion] = useState(0)
    const [viewRoot, setViewRoot] = useState<TreeNode | null>(null)
    const [selected, setSelected] = useState<TreeNode | null>(null)
    const [hovered, setHovered] = useState<TreeNode | null>(null)
    const [recent, setRecent] = useState(info.recentFolders)

    const [analyses, setAnalyses] = useState<Map<string, Analysis>>(new Map())
    const [colorByImportance, setColorByImportance] = useState(false)
    const analysesRef = useRef(analyses)
    analysesRef.current = analyses
    const [ollama, setOllama] = useState<OllamaStatus | null>(null)
    const [update, setUpdate] = useState<UpdateInfo | null>(null)
    const [checkingUpdate, setCheckingUpdate] = useState(false)

    const [showSettings, setShowSettings] = useState(false)
    // The conversation panel stays the way it was left, also the next time the app starts
    const [showExpert, setShowExpertState] = useState(() => localStorage.getItem('expertOpen') === '1')
    const setShowExpert = useCallback((open: boolean | ((current: boolean) => boolean)) => {
        setShowExpertState(current => {
            const next = typeof open === 'function' ? open(current) : open
            localStorage.setItem('expertOpen', next ? '1' : '0')
            return next
        })
    }, [])
    const [settingsVersion, setSettingsVersion] = useState(0)
    const [pullState, setPullState] = useState<Record<string, PullProgress>>({})
    const [pendingTrash, setPendingTrash] = useState<TreeNode[] | null>(null)
    const [trashing, setTrashing] = useState(false)
    const [ghostRunning, setGhostRunning] = useState(false)
    const [ghostCancelling, setGhostCancelling] = useState(false)
    const [ghostProgress, setGhostProgress] = useState<GhostProgress | null>(null)
    const [ghostResults, setGhostResults] = useState<{ folder: string, results: Analysis[] } | null>(null)

    const scanToken = useRef(0)
    // The expert asked for a deletion and is waiting to hear what the user decided
    const trashWaiter = useRef<((outcome: TrashOutcome) => void) | null>(null)
    const modalOpen = showSettings || !!pendingTrash || ghostRunning || !!ghostResults

    // ----- Background information ---------------------------------------------------------

    const refreshOllama = useCallback(async () => {
        try { setOllama(await api.ollamaStatus()) } catch { /* shown as "checking" */ }
    }, [])

    const checkUpdate = useCallback(async () => {
        setCheckingUpdate(true)
        try { setUpdate(await api.checkUpdate()) } catch { /* offline: no badge */ } finally { setCheckingUpdate(false) }
    }, [])

    useEffect(() => {
        refreshOllama()
        checkUpdate()
        const stopScan = api.onScanProgress(setScanProgress)
        const stopGhost = api.onGhostProgress(setGhostProgress)
        // The main process reports how the download of a new version is going
        const stopUpdate = api.onUpdateState(setUpdate)
        const stopPull = api.onPullProgress(progress => setPullState(current => ({ ...current, [progress.name]: progress })))
        // The app may stay open for days: keep looking for new versions
        const recheck = setInterval(checkUpdate, 6 * 60 * 60 * 1000)
        return () => { stopScan(); stopGhost(); stopUpdate(); stopPull(); clearInterval(recheck) }
    }, [])

    // Downloading one of the suggested models, from any of the model menus
    const pulls = useMemo<ModelPulls>(() => ({
        state: pullState,
        start: async (name) => {
            setPullState(current => ({ ...current, [name]: { name, status: 'starting', percent: 0, done: false } }))
            const result = await api.pullModel(name).catch((e): PullProgress => ({ name, status: '', percent: 0, done: true, error: String(e) }))
            setPullState(current => ({ ...current, [name]: result }))
            await refreshOllama()
            if (!result.error) toast('success', t('toast.modelReady', { model: name }))
        },
        cancel: (name) => { api.cancelPull(name) },
    }), [pullState, refreshOllama, toast, t])

    // Until the user decides, AI analysis is offered exactly when Ollama is there to do it
    const ghostEnabled = preferences.ghostEnabled ?? !!ollama?.installed

    // ----- Scanning -----------------------------------------------------------------------

    const openFolder = useCallback(async (folder: string, restoreView?: string, full = false) => {
        const token = ++scanToken.current
        const previous = view
        setScanPath(folder)
        setScanProgress(null)
        setView('scanning')

        let response
        try {
            response = await api.startScan(folder, full)
        } catch (e) {
            response = { ok: false as const, reason: 'error' as const, message: String(e) }
        }
        if (token !== scanToken.current) return // A newer scan has taken over

        if (!response.ok) {
            if (response.reason === 'not-found') {
                toast('error', t('toast.folderMissing', { path: folder }))
                setRecent(await api.forgetRecent(folder))
            } else if (response.reason === 'error') {
                toast('error', t('toast.scanFailed', { message: response.message || '' }))
            }
            setView(tree && previous !== 'welcome' ? 'explore' : 'welcome')
            return
        }

        const parents = buildParentMap(response.root)
        setTree({ root: response.root, parents, stats: response.stats })
        setTreeVersion(v => v + 1)
        const restored = restoreView ? findByPath(response.root, restoreView) : null
        setViewRoot(restored?.type === 'directory' ? restored : response.root)
        setSelected(null)
        setHovered(null)
        setView('explore')
        api.recentFolders().then(setRecent).catch(() => { })

        try {
            const saved = await api.getAnalyses(response.root.path)
            if (token === scanToken.current) setAnalyses(new Map(saved.map(a => [a.path, a])))
        } catch {
            setAnalyses(new Map())
        }
    }, [view, tree, t, toast])

    // On startup, reopen the folder that was open last time
    useEffect(() => {
        if (info.lastFolder) openFolder(info.lastFolder)
    }, [])

    const pickFolder = useCallback(async () => {
        const folder = await api.pickFolder()
        if (folder) openFolder(folder)
    }, [openFolder])

    const cancelScan = useCallback(async () => {
        scanToken.current++
        await api.cancelScan()
        setView(tree ? 'explore' : 'welcome')
    }, [tree])

    /** `full` reads every folder again instead of trusting the ones that look unchanged */
    const rescan = useCallback((full = false) => {
        if (tree) openFolder(tree.root.path, viewRoot?.path, full)
    }, [tree, viewRoot, openFolder])

    const closeFolder = useCallback(() => {
        api.closeFolder()
        setTree(null)
        setViewRoot(null)
        setSelected(null)
        setAnalyses(new Map())
        setColorByImportance(false)
        setView('welcome')
        api.recentFolders().then(setRecent).catch(() => { })
    }, [])

    // ----- Navigation ---------------------------------------------------------------------

    const zoomTo = useCallback((node: TreeNode) => {
        if (node.type !== 'directory') return
        setViewRoot(node)
        setSelected(null)
        setHovered(null)
    }, [])

    const goUp = useCallback(() => {
        if (!tree || !viewRoot) return
        const parent = tree.parents.get(viewRoot)
        if (parent) { setViewRoot(parent); setSelected(viewRoot) }
    }, [tree, viewRoot])

    const select = useCallback((node: TreeNode | null) => setSelected(node), [])

    // Hovering a row in the list lights up its arc in the chart, without re-rendering the chart
    const hoverFromList = useCallback((node: TreeNode | null) => {
        document.querySelectorAll('.sunburst-arc.is-hover').forEach(el => el.classList.remove('is-hover'))
        if (node) document.querySelector(`.sunburst-arc[data-path="${CSS.escape(node.path)}"]`)?.classList.add('is-hover')
    }, [])

    // ----- Deleting -----------------------------------------------------------------------

    const requestTrash = useCallback((nodes: TreeNode[]) => {
        const real = nodes.filter(n => !n.aggregate && n !== tree?.root)
        if (real.length) setPendingTrash(real)
    }, [tree])

    const settleTrash = (outcome: TrashOutcome) => {
        trashWaiter.current?.(outcome)
        trashWaiter.current = null
    }

    const cancelTrash = () => {
        setPendingTrash(null)
        settleTrash({ cancelled: true, trashed: [], failed: [], freedBytes: 0 })
    }

    const confirmTrash = async () => {
        if (!tree || !pendingTrash) return
        setTrashing(true)
        const outcome: TrashOutcome = { cancelled: false, trashed: [], failed: [], freedBytes: 0 }
        try {
            const result = await api.trash(pendingTrash.map(n => n.path))
            const removed = pendingTrash.filter(n => result.trashed.includes(n.path))

            // Step out of anything that is about to disappear
            let nextRoot = viewRoot
            for (const node of removed) {
                if (nextRoot && isInside(node, nextRoot, tree.parents)) nextRoot = tree.parents.get(node) || tree.root
            }
            const selectionGone = selected && removed.some(node => isInside(node, selected, tree.parents))

            const freed = removeNodes(tree.root, tree.parents, result.trashed)
            outcome.trashed = result.trashed
            outcome.failed = result.failed
            outcome.freedBytes = freed
            setViewRoot(nextRoot)
            if (selectionGone) setSelected(null)
            setHovered(null)
            setTreeVersion(v => v + 1)
            setAnalyses(current => {
                const next = new Map(current)
                for (const p of result.trashed) next.delete(p)
                return next
            })
            setGhostResults(current => current && { ...current, results: current.results.filter(r => !result.trashed.includes(r.path)) })

            if (result.trashed.length) toast('success', t('toast.trashed', { count: result.trashed.length, size: formatBytes(freed) }))
            if (result.failed.length) {
                toast('error', t('toast.trashFailed', { count: result.failed.length, message: result.failed[0].message }))
            }
        } catch (e) {
            toast('error', t('toast.trashFailed', { count: pendingTrash.length, message: String(e) }))
            outcome.failed = pendingTrash.map(n => ({ path: n.path, message: String(e) }))
        } finally {
            setTrashing(false)
            setPendingTrash(null)
            settleTrash(outcome)
        }
    }

    // ----- AI analysis --------------------------------------------------------------------

    const analyze = useCallback(async (node: TreeNode) => {
        setGhostProgress(null)
        setGhostCancelling(false)
        setGhostRunning(true)
        try {
            const response = await api.startGhostScan(node.path, language === 'zh-TW' ? 'Traditional Chinese' : 'English')
            if (!response.ok) {
                const message = response.reason === 'ollama-not-running' ? t('toast.ollamaNotRunning')
                    : response.reason === 'model-missing' ? t('toast.modelMissing', { model: response.model || '' })
                        : t('toast.analysisFailed', { message: response.message || '' })
                toast('error', message)
                refreshOllama()
                return
            }
            setAnalyses(current => {
                const next = new Map(current)
                for (const a of response.results) next.set(a.path, a)
                return next
            })
            if (response.failed > 0) toast('error', t('toast.someFailed', { count: response.failed, message: response.error }))
            if (response.results.length > 0) {
                setColorByImportance(true)
                if (!response.cancelled) setGhostResults({ folder: node.name, results: response.results })
            } else if (!response.cancelled && response.failed === 0) {
                toast('info', t('toast.nothingToAnalyze'))
            }
        } catch (e) {
            toast('error', t('toast.analysisFailed', { message: String(e) }))
        } finally {
            setGhostRunning(false)
        }
    }, [language, t, toast, refreshOllama])

    const cancelGhost = async () => {
        setGhostCancelling(true)
        await api.cancelGhostScan()
    }

    const revealFromResults = (itemPath: string) => {
        if (!tree) return
        const node = findByPath(tree.root, itemPath)
        if (!node) return
        const parent = tree.parents.get(node)
        if (parent) setViewRoot(parent)
        setSelected(node)
        setGhostResults(null)
    }

    // A path in one of the expert's answers was clicked: show that item, and keep the conversation open
    const revealFromExpert = useCallback((node: TreeNode) => {
        if (!tree) return
        const parent = tree.parents.get(node)
        if (!parent) { setViewRoot(tree.root); setSelected(null); return }
        setViewRoot(parent)
        setSelected(node)
    }, [tree])

    // What the expert may do here on the user's behalf. Deleting goes through the same
    // confirmation as the Delete key: the expert proposes, the user decides.
    const expertActions = useMemo<ExpertActions>(() => ({
        show: (node) => {
            if (node.type === 'directory') zoomTo(node)
            else revealFromExpert(node)
        },
        reveal: (node) => api.reveal(node.path),
        trash: (nodes) => new Promise<TrashOutcome>((resolve) => {
            const real = nodes.filter(n => !n.aggregate && n !== tree?.root)
            if (!real.length) return resolve({ cancelled: true, trashed: [], failed: [], freedBytes: 0 })
            // A request that was still open is answered as declined
            settleTrash({ cancelled: true, trashed: [], failed: [], freedBytes: 0 })
            trashWaiter.current = resolve
            setPendingTrash(real)
        }),
        openRecycleBin: () => api.openRecycleBin().catch(() => false),
        colorBy: (mode) => {
            if (mode === 'importance' && analysesRef.current.size === 0) return false
            setColorByImportance(mode === 'importance')
            return true
        },
    }), [tree, zoomTo, revealFromExpert])

    // ----- Keyboard and drag & drop -------------------------------------------------------

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const mod = e.ctrlKey || e.metaKey
            const key = e.key.toLowerCase()
            // Never let the page reload itself: that would throw away the scan
            if (e.key === 'F5' || (mod && key === 'r')) {
                e.preventDefault()
                if (!modalOpen && view === 'explore') rescan(e.shiftKey)
                return
            }
            if (modalOpen || view === 'scanning') return
            const target = e.target as HTMLElement
            // Ctrl+E opens and closes the expert from anywhere, also while typing a question
            if (mod && key === 'e' && ghostEnabled) { e.preventDefault(); setShowExpert(open => !open); return }
            if (target.closest('input, textarea, select')) return

            if (mod && key === 'o') { e.preventDefault(); pickFolder() }
            else if (mod && e.key === ',') { e.preventDefault(); setShowSettings(true) }
            else if (view !== 'explore') return
            else if (e.key === 'Escape') setSelected(null)
            else if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) { e.preventDefault(); goUp() }
            else if (e.key === 'Enter' && selected?.type === 'directory' && !target.closest('button')) zoomTo(selected)
            else if (e.key === 'Delete' && selected) requestTrash([selected])
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [modalOpen, view, selected, rescan, pickFolder, goUp, zoomTo, requestTrash, ghostEnabled, setShowExpert])

    useEffect(() => {
        const allow = (e: DragEvent) => e.preventDefault()
        const drop = async (e: DragEvent) => {
            e.preventDefault()
            if (modalOpen || view === 'scanning') return
            const file = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined
            if (!file?.path) return
            const folder = await api.resolveFolder(file.path)
            if (folder) openFolder(folder)
        }
        window.addEventListener('dragover', allow)
        window.addEventListener('drop', drop)
        return () => { window.removeEventListener('dragover', allow); window.removeEventListener('drop', drop) }
    }, [modalOpen, view, openFolder])

    // ----- Rendering ----------------------------------------------------------------------

    const importance = useMemo(
        () => (colorByImportance ? new Map([...analyses].map(([p, a]) => [p, a.importance])) : null),
        [colorByImportance, analyses]
    )
    const breadcrumbs = tree && viewRoot ? pathTo(viewRoot, tree.parents) : []
    const detailsNode = selected || viewRoot
    const parentOf = useCallback((node: TreeNode) => tree?.parents.get(node) || null, [tree])
    const pendingBytes = pendingTrash?.reduce((sum, n) => sum + n.size, 0) || 0

    return (
        <div className="relative flex h-screen w-full flex-col bg-[#070a13] text-slate-100 overflow-hidden">
            {/* Title bar */}
            <header
                className="drag-region h-11 shrink-0 flex items-center justify-between border-b border-white/5 bg-[#0b0f1a]"
                style={{
                    paddingLeft: info.platform === 'darwin' ? 84 : 14,
                    // On Windows the native window buttons overlay the right edge of the title bar
                    paddingRight: 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 0.5rem)',
                }}
            >
                <div className="flex items-center gap-2.5">
                    <img src={iconUrl} alt="" className="w-5 h-5" draggable={false} />
                    <span className="text-[13px] font-semibold text-slate-300 tracking-wide">SpaceScope</span>
                </div>
                <div className="no-drag flex items-center gap-1.5">
                    {update?.hasUpdate && <UpdateControl update={update} variant="pill" onRetry={checkUpdate} />}
                    <button onClick={() => setShowSettings(true)} className="icon-button" title={t('settings.title')} data-testid="open-settings">
                        <Settings className="w-4 h-4" />
                    </button>
                </div>
            </header>

            <div className="relative flex-1 flex min-h-0">
            {ghostEnabled && (
                <ExpertChat
                    open={showExpert}
                    onOpenChange={setShowExpert}
                    scan={tree && viewRoot && view !== 'welcome' ? { root: tree.root, stats: tree.stats, viewRoot, selected } : null}
                    scanning={view === 'scanning' ? scanPath : null}
                    analyses={analyses}
                    platform={info.platform}
                    language={language}
                    treeVersion={treeVersion}
                    settingsVersion={settingsVersion}
                    ollama={ollama}
                    pulls={pulls}
                    onReveal={revealFromExpert}
                    actions={expertActions}
                    onOpenSettings={() => setShowSettings(true)}
                />
            )}
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
            {view === 'welcome' && (
                <Welcome
                    info={info}
                    recent={recent}
                    onPick={pickFolder}
                    onOpen={openFolder}
                    onForget={async (folder) => setRecent(await api.forgetRecent(folder))}
                />
            )}

            {view === 'scanning' && <ScanOverlay path={scanPath} progress={scanProgress} onCancel={cancelScan} />}

            {view === 'explore' && tree && viewRoot && detailsNode && (
                <div className="flex-1 flex min-h-0" data-testid="explore">
                    <main className="flex-1 flex flex-col min-w-0">
                        {/* Toolbar */}
                        <div className="h-12 shrink-0 flex items-center gap-2 px-3 border-b border-white/5">
                            <button onClick={closeFolder} className="icon-button" title={t('toolbar.home')} data-testid="go-home">
                                <Home className="w-4 h-4" />
                            </button>
                            <nav className="flex-1 min-w-0 flex items-center gap-0.5 overflow-hidden text-sm" data-testid="breadcrumbs">
                                {breadcrumbs.map((node, index) => {
                                    const last = index === breadcrumbs.length - 1
                                    return (
                                        <span key={node.path} className={`flex items-center gap-0.5 ${last ? 'min-w-0' : 'shrink-0'}`}>
                                            {index > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                                            <button
                                                onClick={() => { if (!last) { setViewRoot(node); setSelected(null) } }}
                                                className={`px-1.5 py-1 rounded-md truncate ${last ? 'max-w-full text-white font-medium cursor-default' : 'max-w-[14rem] text-slate-400 hover:text-white hover:bg-white/5'}`}
                                                title={node.path}
                                            >
                                                {index === 0 ? node.path : node.name}
                                            </button>
                                        </span>
                                    )
                                })}
                            </nav>
                            {analyses.size > 0 && (
                                <button
                                    onClick={() => setColorByImportance(!colorByImportance)}
                                    className={`chip-button ${colorByImportance ? 'is-active' : ''}`}
                                    title={t('toolbar.colorHelp')}
                                    data-testid="toggle-color"
                                >
                                    <Palette className="w-3.5 h-3.5" />
                                    {colorByImportance ? t('toolbar.colorImportance') : t('toolbar.colorFolder')}
                                </button>
                            )}
                            <button onClick={e => rescan(e.shiftKey)} className="chip-button" title={t(info.platform === 'win32' && !tree.stats.reusedDirs ? 'toolbar.rescanHelp' : 'toolbar.rescanHelpQuick')} data-testid="rescan">
                                <RefreshCw className="w-3.5 h-3.5" />{t('toolbar.rescan')}
                            </button>
                            <button onClick={pickFolder} className="chip-button" title={t('toolbar.openHelp')}>
                                <FolderOpen className="w-3.5 h-3.5" />{t('toolbar.open')}
                            </button>
                        </div>

                        {/* Chart */}
                        <div className="flex-1 min-h-0 relative chart-bg p-4">
                            <Sunburst
                                root={viewRoot}
                                canGoUp={viewRoot !== tree.root}
                                selectedPath={selected?.path || null}
                                importance={importance}
                                onHover={setHovered}
                                onSelect={select}
                                onZoom={zoomTo}
                                onGoUp={goUp}
                            />
                            {colorByImportance && (
                                <div className="absolute left-5 bottom-4 text-[11px] text-slate-400" data-testid="legend">
                                    <div className="h-1.5 w-44 rounded-full" style={{ background: 'linear-gradient(90deg, hsl(0 72% 52%), hsl(75 72% 52%), hsl(150 72% 52%))' }} />
                                    <div className="flex justify-between mt-1"><span>{t('legend.low')}</span><span>{t('legend.high')}</span></div>
                                </div>
                            )}
                        </div>

                        {/* Status bar */}
                        <footer className="h-8 shrink-0 flex items-center justify-between gap-4 px-4 border-t border-white/5 text-[11px] text-slate-500">
                            <span className="truncate font-mono">{hovered?.path || selected?.path || ''}</span>
                            <span className="shrink-0 tabular-nums" data-testid="scan-stats">
                                {t('status.summary', {
                                    files: formatNumber(tree.root.fileCount || 0, locale),
                                    folders: formatNumber(tree.stats.dirs, locale),
                                    time: formatDuration(tree.stats.durationMs),
                                })}
                                {!!tree.stats.reusedDirs && (
                                    <span className="ml-3" title={t('status.reusedHelp')} data-testid="scan-reused">
                                        {t('status.reused', { count: formatNumber(tree.stats.reusedDirs, locale) })}
                                    </span>
                                )}
                                {tree.stats.skipped > 0 && (
                                    <span className="ml-3 text-amber-400/80" title={t('status.skippedHelp')}>
                                        {t('status.skipped', { count: formatNumber(tree.stats.skipped, locale) })}
                                    </span>
                                )}
                            </span>
                        </footer>
                    </main>

                    <DetailsPanel
                        node={detailsNode}
                        viewRoot={viewRoot}
                        scanRoot={tree.root}
                        parentOf={parentOf}
                        selected={selected}
                        analyses={analyses}
                        ghostAvailable={ghostEnabled}
                        treeVersion={treeVersion}
                        platform={info.platform}
                        onSelect={select}
                        onZoom={zoomTo}
                        onTrash={requestTrash}
                        onAnalyze={analyze}
                        onHover={hoverFromList}
                    />
                </div>
            )}
            </div>
            </div>

            {showSettings && (
                <SettingsModal
                    version={info.version}
                    preferences={preferences}
                    ghostEnabled={ghostEnabled}
                    ollama={ollama}
                    update={update}
                    pulls={pulls}
                    checkingUpdate={checkingUpdate}
                    onPreferences={onPreferences}
                    onRefreshOllama={refreshOllama}
                    onCheckUpdate={checkUpdate}
                    onCacheCleared={() => { setAnalyses(new Map()); setColorByImportance(false) }}
                    onClose={() => { setShowSettings(false); setSettingsVersion(v => v + 1) }}
                />
            )}

            {ghostResults && !ghostRunning && (
                <GhostResultsModal
                    folderName={ghostResults.folder}
                    results={ghostResults.results}
                    onClose={() => setGhostResults(null)}
                    onReveal={revealFromResults}
                    onTrash={(paths) => {
                        const nodes = tree ? paths.map(p => findByPath(tree.root, p)).filter((n): n is TreeNode => !!n) : []
                        requestTrash(nodes)
                    }}
                />
            )}

            {ghostRunning && <GhostProgressModal progress={ghostProgress} cancelling={ghostCancelling} onCancel={cancelGhost} />}

            {pendingTrash && (
                <Modal
                    title={<><AlertTriangle className="w-5 h-5 text-rose-400" />{t('trash.title')}</>}
                    onClose={trashing ? undefined : cancelTrash}
                    width="max-w-md"
                    testId="confirm-trash"
                    footer={
                        <div className="flex justify-end gap-2">
                            <button onClick={cancelTrash} disabled={trashing} className="secondary-button">{t('common.cancel')}</button>
                            <button onClick={confirmTrash} disabled={trashing} className="primary-button !bg-rose-600 hover:!bg-rose-500" data-testid="confirm-trash-button" autoFocus>
                                <Trash2 className="w-4 h-4" />{trashing ? t('trash.working') : t('trash.confirm')}
                            </button>
                        </div>
                    }
                >
                    <div className="p-6">
                        <p className="text-sm text-slate-300 leading-relaxed">
                            {pendingTrash.length === 1
                                ? t('trash.one', { size: formatBytes(pendingBytes) })
                                : t('trash.many', { count: pendingTrash.length, size: formatBytes(pendingBytes) })}
                        </p>
                        <ul className="mt-3 max-h-40 overflow-y-auto rounded-lg bg-black/30 border border-white/5 p-3 space-y-1">
                            {pendingTrash.slice(0, 50).map(node => {
                                const risk = riskOf(node)
                                const warn = risk && risk.level !== 'regenerable'
                                return (
                                    <li key={node.path} className="text-xs text-slate-300 font-mono break-all" data-testid="trash-item" data-risk={risk?.level || ''}>
                                        {node.path}
                                        {warn && (
                                            <span className="mt-0.5 mb-1 flex items-start gap-1 font-sans text-[11px] leading-snug text-amber-300">
                                                <AlertTriangle className="w-3 h-3 mt-px shrink-0" />{t(`trash.risk.${risk.kind}`)}
                                            </span>
                                        )}
                                    </li>
                                )
                            })}
                            {pendingTrash.length > 50 && <li className="text-xs text-slate-500">…</li>}
                        </ul>
                        {pendingTrash.some(node => { const level = riskOf(node)?.level; return !!level && level !== 'regenerable' }) && (
                            <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200" data-testid="trash-warning">{t('trash.riskSummary')}</p>
                        )}
                        <p className="mt-3 text-xs text-slate-500">{info.platform === 'darwin' ? t('trash.noteMac') : t('trash.note')}</p>
                    </div>
                </Modal>
            )}
        </div>
    )
}

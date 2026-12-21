import { useState, useEffect } from 'react'
import { SunburstChart } from './components/SunburstChart'
import { ChevronRight, Folder, ArrowLeft, Trash2, ExternalLink, FileText, Film, Image as ImageIcon, Music, ChevronLeft, Settings, X, Ghost, Scan, Square, Download, RefreshCw } from 'lucide-react'

// Helper to format bytes
const formatBytes = (bytes: number, decimals = 2) => {
    if (!+bytes) return '0 Bytes'
    const k = 1024
    const dm = decimals < 0 ? 0 : decimals
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`
}

const formatDate = (ms: number) => {
    if (!ms) return '-'
    return new Date(ms).toLocaleString()
}

// Build a file:// URL that works for both POSIX paths (/Users/a/b.png) and
// Windows paths (C:\Users\a\b.png, \\server\share\b.png).
function toFileUrl(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/')
    const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')
    if (encoded.startsWith('//')) return `file:${encoded}` // UNC path
    return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

interface OllamaStatus {
    running: boolean
    version: string | null
    models: { name: string, size: number, vision: boolean }[]
}

interface UpdateInfo {
    currentVersion: string
    latestVersion: string | null
    hasUpdate: boolean
    error?: string
}

function App() {
    const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
    const [checkingUpdate, setCheckingUpdate] = useState(false)

    const checkForUpdate = async () => {
        setCheckingUpdate(true)
        try {
            setUpdateInfo(await window.ipcRenderer.invoke('app:checkUpdate'))
        } catch (e) {
            console.error('Update check failed:', e)
        } finally {
            setCheckingUpdate(false)
        }
    }

    const openReleasePage = () => window.ipcRenderer.invoke('app:openReleasePage')

    useEffect(() => {
        checkForUpdate()
    }, [])

    const [data, setData] = useState<any>(null)
    const [loading, setLoading] = useState(false)
    const [rootPath, setRootPath] = useState<string>('')

    // Track current view in the hierarchy for breadcrumbs/chart
    const [currentRoot, setCurrentRoot] = useState<any>(null)
    // Selected node for details/preview
    const [selectedNode, setSelectedNode] = useState<any>(null)
    // Track hover for side panel details
    const [hoveredNode, setHoveredNode] = useState<any>(null)
    const [previewContent, setPreviewContent] = useState<string | null>(null)

    // Settings
    const [showSettings, setShowSettings] = useState(false)
    const [ghostFileDetectionEnabled, setGhostFileDetectionEnabled] = useState(false)
    const [ollamaInstalled, setOllamaInstalled] = useState<boolean | null>(null)

    // Ghost Scanning State
    const [isGhostScanning, setIsGhostScanning] = useState(false)
    const [ghostScanProgress, setGhostScanProgress] = useState({ current: 0, total: 0, currentFile: '', status: '' })
    const [importanceMap, setImportanceMap] = useState<Map<string, number>>(new Map())

    // Ghost Settings (configurable)
    const [llmModel, setLlmModel] = useState('gpt-oss:20b')
    const [vlmModel, setVlmModel] = useState('devstral-small-2:24b')
    const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus | null>(null)
    const [loadingModels, setLoadingModels] = useState(false)

    // Installed models come from the local Ollama, so the menus follow whatever is installed there
    const refreshOllamaModels = async () => {
        setLoadingModels(true)
        try {
            setOllamaStatus(await window.ipcRenderer.invoke('ollama:getStatus'))
        } catch (e) {
            console.error('Failed to list Ollama models:', e)
        } finally {
            setLoadingModels(false)
        }
    }

    useEffect(() => {
        if (showSettings) refreshOllamaModels()
    }, [showSettings])

    const renderModelSelect = (value: string, visionOnly: boolean, onSelect: (model: string) => void) => {
        const installed = ollamaStatus?.models || []
        // Only narrow to vision models when Ollama tells us which ones they are
        const candidates = visionOnly && installed.some(m => m.vision) ? installed.filter(m => m.vision) : installed
        const isInstalled = candidates.some(m => m.name === value)
        return (
            <select
                value={value}
                onChange={(e) => onSelect(e.target.value)}
                className="w-full px-3 py-2 bg-black/30 border border-white/10 rounded-lg text-sm text-slate-200 focus:outline-none focus:border-purple-500/50"
            >
                {!isInstalled && (
                    <option value={value}>{value}{ollamaStatus?.running ? ' (not installed)' : ''}</option>
                )}
                {candidates.map(m => (
                    <option key={m.name} value={m.name}>
                        {m.name} ({(m.size / 1024 ** 3).toFixed(1)} GB)
                    </option>
                ))}
            </select>
        )
    }
    const [videoFrameCount, setVideoFrameCount] = useState(10)
    const [importanceRules, setImportanceRules] = useState('')

    // Scan results
    const [scanResults, setScanResults] = useState<any[]>([])
    const [showResults, setShowResults] = useState(false)
    const [sortField, setSortField] = useState<'importance' | 'size' | 'name' | 'modifiedAt'>('importance')
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc')

    // Init settings
    useState(() => {
        const initSettings = async () => {
            // Check Ollama status
            const hasOllama = await window.ipcRenderer.invoke('check-ollama')
            setOllamaInstalled(hasOllama)

            // Load saved preference or default based on Ollama
            const saved = localStorage.getItem('ghostFileDetectionEnabled')
            if (saved !== null) {
                setGhostFileDetectionEnabled(saved === 'true')
            } else {
                setGhostFileDetectionEnabled(hasOllama)
                localStorage.setItem('ghostFileDetectionEnabled', String(hasOllama))
            }

            // Load ghost settings from backend
            try {
                const settings = await window.ipcRenderer.invoke('ghost:getSettings')
                if (settings) {
                    setLlmModel(settings.llmModel || 'gpt-oss:20b')
                    setVlmModel(settings.vlmModel || 'devstral-small-2:24b')
                    setVideoFrameCount(settings.videoFrameCount || 10)
                    setImportanceRules(settings.importanceRules || '')
                }
            } catch (e) {
                console.warn('Failed to load ghost settings:', e)
            }
        }
        initSettings()
    })

    const toggleGhostFileDetection = () => {
        const newValue = !ghostFileDetectionEnabled
        setGhostFileDetectionEnabled(newValue)
        localStorage.setItem('ghostFileDetectionEnabled', String(newValue))
    }

    // Listen for ghost scan progress updates
    useEffect(() => {
        const handleProgress = (_event: any, progress: any) => {
            setGhostScanProgress(progress)
            if (progress.status === 'completed' || progress.status === 'cancelled') {
                setIsGhostScanning(false)
            }
        }

        window.ipcRenderer.on('ghost:scanProgress', handleProgress)

        return () => {
            window.ipcRenderer.off('ghost:scanProgress', handleProgress)
        }
    }, [])

    const handleStartGhostScan = async (dirPath: string) => {
        if (!ollamaInstalled) {
            alert('Ollama is not installed. Please install Ollama to use Ghost File Detection.')
            return
        }

        setIsGhostScanning(true)
        setGhostScanProgress({ current: 0, total: 0, currentFile: '', status: 'starting' })

        try {
            const result = await window.ipcRenderer.invoke('ghost:startScan', dirPath)
            if (result.failed > 0) {
                alert(`${result.failed} item(s) could not be analyzed and were left unscored.\n\n${result.error}\n\nCheck that Ollama is running and that the LLM model selected in Settings is installed.`)
            }
            if (result.success && result.results) {
                // Build importance map from results
                const newMap = new Map<string, number>()
                for (const analysis of result.results) {
                    newMap.set(analysis.path, analysis.importance)
                }
                setImportanceMap(newMap)
                setScanResults(result.results)
                setShowResults(true)
            }
        } catch (error) {
            console.error('Ghost scan failed:', error)
        } finally {
            setIsGhostScanning(false)
        }
    }

    const handleCancelGhostScan = async () => {
        console.log('[Frontend] Cancelling ghost scan...')
        // Immediately update UI to show cancelling state
        setGhostScanProgress(prev => ({ ...prev, status: 'cancelling' }))
        await window.ipcRenderer.invoke('ghost:cancelScan')
        // Keep modal open until backend confirms cancellation via progress event
    }

    const loadData = async (pathToCheck: string) => {
        setLoading(true)
        try {
            const result = await window.ipcRenderer.invoke('scan-directory', pathToCheck)
            setData(result)
            setCurrentRoot(result)
        } catch (error) {
            console.error(error)
        } finally {
            setLoading(false)
        }
    }

    const handleSelectDrive = async () => {
        const selectedPath = await window.ipcRenderer.invoke('dialog:openFile')
        if (selectedPath) {
            setRootPath(selectedPath)
            loadData(selectedPath)
        }
    }

    // On startup, reopen the folder that was selected last time (if it still exists)
    useEffect(() => {
        window.ipcRenderer.invoke('app:getLastFolder').then((lastFolder: string | null) => {
            if (lastFolder) {
                setRootPath(lastFolder)
                loadData(lastFolder)
            }
        })
    }, [])

    const handleNodeClick = async (node: any) => {
        setSelectedNode(node)
        if (node.type === 'file') {
            const isImage = /\.(jpg|jpeg|png|gif|webp)$/i.test(node.name)
            const isVideo = /\.(mp4|webm|ogg|mov)$/i.test(node.name)

            if (isImage || isVideo) {
                setPreviewContent(null)
            } else {
                const content = await window.ipcRenderer.invoke('fs:readPreview', node.path)
                setPreviewContent(content)
            }
        } else {
            setPreviewContent(null)
        }
    }

    const handleOpen = async (path: string) => {
        await window.ipcRenderer.invoke('shell:open', path)
    }

    // Helper to find a node by path in the tree
    const findNodeByPath = (node: any, path: string): any => {
        if (node.path === path) return node
        if (node.children) {
            for (const child of node.children) {
                const found = findNodeByPath(child, path)
                if (found) return found
            }
        }
        return null
    }

    const handleDelete = async (path: string) => {
        console.log('Attempting to delete:', path)
        if (confirm(`Are you sure you want to move "${path}" to trash?`)) {
            try {
                // Determine parent path to select after deletion
                const isWin = path.includes('\\')
                const sep = isWin ? '\\' : '/'
                const parentPath = path.substring(0, path.lastIndexOf(sep))

                await window.ipcRenderer.invoke('shell:trash', path)

                if (rootPath) {
                    // Small delay, then reload and select parent
                    setTimeout(async () => {
                        setLoading(true)
                        try {
                            const result = await window.ipcRenderer.invoke('scan-directory', rootPath)
                            setData(result)
                            setCurrentRoot(result)

                            // Try to find parent node to select
                            if (parentPath) {
                                const parentNode = findNodeByPath(result, parentPath)
                                setSelectedNode(parentNode || result)
                            }
                        } finally {
                            setLoading(false)
                        }
                    }, 500)
                }
            } catch (e) {
                alert(`Failed to delete: ${e}`)
            }
        }
    }

    const handleGoBack = () => {
        if (selectedNode && selectedNode !== currentRoot) {
            const isWin = selectedNode.path.includes('\\')
            const sep = isWin ? '\\' : '/'
            const parentPath = selectedNode.path.substring(0, selectedNode.path.lastIndexOf(sep))
            if (data) {
                const parent = findNodeByPath(data, parentPath)
                if (parent) setSelectedNode(parent)
                else setSelectedNode(null)
            }
        } else if (currentRoot && currentRoot !== data) {
            setSelectedNode(null)
        }
    }

    // Display: If something is selected, SHOW IT (Lock). Otherwise show hover, or root.
    const activeNode = selectedNode || hoveredNode || currentRoot

    // Determine file icon
    const getFileIcon = (name: string) => {
        if (/\.(mp4|mov|avi|mkv)$/i.test(name)) return <Film className="w-4 h-4 text-pink-400" />
        if (/\.(mp3|wav|ogg)$/i.test(name)) return <Music className="w-4 h-4 text-pink-400" />
        if (/\.(jpg|jpeg|png|gif|webp)$/i.test(name)) return <ImageIcon className="w-4 h-4 text-pink-400" />
        return <FileText className="w-4 h-4 text-slate-400" />
    }

    return (
        <div className="flex h-screen w-full flex-col bg-gray-950 text-slate-100 font-sans overflow-hidden selection:bg-purple-500/30">
            {/* Title Bar */}
            <div className="drag-region h-10 w-full bg-gray-900/50 flex items-center justify-between px-4 border-b border-white/5 backdrop-blur-sm"
                style={{
                    WebkitAppRegion: 'drag',
                    // On Windows the native window buttons overlay the right edge of the title bar;
                    // reserve their width (zero on platforms without a title bar overlay).
                    paddingRight: 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 1rem)',
                } as any}
            >
                <div className="w-8"></div> {/* Spacer for centering */}
                <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">SpaceScope</span>
                <div className="flex items-center gap-2">
                    {updateInfo?.hasUpdate && (
                        <button
                            onClick={openReleasePage}
                            className="flex items-center gap-1.5 px-2.5 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-full text-emerald-300 hover:text-emerald-200 text-xs font-medium transition-colors no-drag"
                            style={{ WebkitAppRegion: 'no-drag' } as any}
                            title={`SpaceScope v${updateInfo.latestVersion} is available (you have v${updateInfo.currentVersion}). Click to download.`}
                        >
                            <Download className="w-3.5 h-3.5" />
                            v{updateInfo.latestVersion} available
                        </button>
                    )}
                    <button
                        onClick={() => setShowSettings(true)}
                        className="p-1.5 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition-colors no-drag"
                        style={{ WebkitAppRegion: 'no-drag' } as any}
                        title="Settings"
                    >
                        <Settings className="w-4 h-4" />
                    </button>
                </div>
            </div>

            <div className="flex-1 flex flex-col relative overflow-hidden">
                {loading && (
                    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/60 backdrop-blur-md">
                        <div className="h-12 w-12 border-4 border-purple-500/30 border-t-purple-500 rounded-full animate-spin mb-4"></div>
                        <div className="text-xl font-light text-purple-200 animate-pulse">Scanning Galaxy...</div>
                        <div className="text-sm text-purple-400/60 mt-2 font-mono">{rootPath}</div>
                    </div>
                )}

                {!data && !loading && (
                    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center animate-in fade-in zoom-in duration-500">
                        <h1 className="text-7xl font-thin tracking-tighter bg-gradient-to-br from-white via-slate-200 to-slate-600 bg-clip-text text-transparent mb-6">
                            SpaceScope
                        </h1>
                        <p className="text-slate-400 font-light text-xl max-w-md mb-12 leading-relaxed">
                            Visualize your disk usage with clarity. <br />
                            Select a folder to begin your journey.
                        </p>
                        <button
                            onClick={handleSelectDrive}
                            className="group relative px-8 py-4 bg-purple-600 hover:bg-purple-500 rounded-2xl transition-all duration-300 shadow-[0_0_40px_-10px_rgba(147,51,234,0.3)] hover:shadow-[0_0_60px_-10px_rgba(147,51,234,0.5)] active:scale-95"
                        >
                            <span className="text-white font-medium text-lg flex items-center gap-2">
                                <Folder className="w-5 h-5" /> Select Folder
                            </span>
                        </button>
                    </div>
                )}

                {data && (
                    <div className="flex h-full animate-in fade-in duration-700">

                        {/* Left: Chart Area */}
                        <div className="flex-1 flex flex-col relative min-w-0" onClick={() => setSelectedNode(null)}>
                            {/* Header / Breadcrumbs */}
                            <div className="h-16 flex items-center px-6 border-b border-white/5 bg-gray-900/20 backdrop-blur-sm justify-between">
                                <div className="flex items-center gap-2 text-sm text-slate-400 overflow-hidden whitespace-nowrap mask-linear-fade">
                                    <button onClick={(e) => { e.stopPropagation(); setData(null); setCurrentRoot(null); }} className="hover:text-white transition-colors">
                                        <ArrowLeft className="w-4 h-4" />
                                    </button>
                                    <span className="opacity-20">|</span>
                                    <span className="font-mono text-purple-400">{rootPath}</span>
                                    {currentRoot !== data && (
                                        <>
                                            <ChevronRight className="w-3 h-3 opacity-50" />
                                            <span className="text-slate-200">.../{currentRoot?.name}</span>
                                        </>
                                    )}
                                </div>
                                <div className="text-xs font-mono text-slate-500">
                                    {formatBytes(currentRoot?.size || 0)}
                                </div>
                            </div>

                            {/* Main Visualization */}
                            <div className="flex-1 flex items-center justify-center p-4 relative overflow-hidden">
                                <div className="z-10 relative flex-1 w-full h-full" onClick={(e) => e.stopPropagation()}>
                                    <SunburstChart
                                        data={currentRoot || data}
                                        width={undefined} // Let it be responsive/controlled by parent if needed, or default
                                        height={600}
                                        importanceMap={importanceMap}
                                        onHover={setHoveredNode}
                                        onClick={handleNodeClick}
                                    />
                                </div>

                                {/* Active Item Info (Bottom Left) */}
                                <div className="absolute bottom-6 left-6 z-20 pointer-events-none">
                                    <div className="text-left bg-black/40 backdrop-blur-md p-4 rounded-xl border border-white/5 shadow-2xl">
                                        <div className="text-3xl font-thin text-white tracking-tighter">
                                            {formatBytes((hoveredNode || selectedNode || currentRoot)?.size || 0)}
                                        </div>
                                        <div className="text-xs font-medium text-purple-300 uppercase tracking-widest mt-1 truncate max-w-[200px]">
                                            {(hoveredNode || selectedNode || currentRoot)?.name}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Right: Details Panel */}
                        <div className="w-96 border-l border-white/5 bg-gray-900/40 backdrop-blur-md flex flex-col shadow-2xl">
                            <div className="p-6 border-b border-white/5 bg-gray-900/60">
                                <div className="flex items-center justify-between mb-4">
                                    <div className="flex items-center gap-2">
                                        {(selectedNode && selectedNode !== data) && (
                                            <button
                                                onClick={handleGoBack}
                                                className="p-1 hover:bg-white/10 rounded transition-colors text-slate-400 hover:text-white"
                                                title="Go to Parent Folder"
                                            >
                                                <ChevronLeft className="w-5 h-5" />
                                            </button>
                                        )}
                                        <h2 className="text-lg font-medium text-white truncate flex-1 max-w-[200px]" title={activeNode?.name}>
                                            {activeNode?.name}
                                        </h2>
                                    </div>

                                    {selectedNode && selectedNode === activeNode && (
                                        <div className="flex gap-2">
                                            <button
                                                onClick={() => handleOpen(selectedNode.path)}
                                                className="p-2 hover:bg-blue-500/20 text-blue-400 rounded-lg transition-colors"
                                                title="Open"
                                            >
                                                <ExternalLink className="w-4 h-4" />
                                            </button>
                                            <button
                                                onClick={() => handleDelete(selectedNode.path)}
                                                className="p-2 hover:bg-red-500/20 text-red-400 rounded-lg transition-colors"
                                                title="Delete"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <p className="text-3xl font-light text-purple-400 mb-6 font-mono tracking-tight">
                                    {formatBytes(activeNode?.size || 0)}
                                </p>

                                <div className="space-y-3 text-sm text-slate-400 bg-black/20 p-4 rounded-xl border border-white/5">
                                    <div className="flex justify-between">
                                        <span>Type</span>
                                        <span className="text-slate-200 font-medium">{activeNode?.children ? 'Directory' : 'File'}</span>
                                    </div>
                                    <div className="flex flex-col gap-1">
                                        <span>Path</span>
                                        <span className="text-xs text-slate-500 font-mono break-all leading-relaxed select-text">
                                            {activeNode?.path}
                                        </span>
                                    </div>
                                    <div className="flex justify-between pt-2 border-t border-white/5">
                                        <span>Modified</span>
                                        <span className="text-slate-300">{formatDate(activeNode?.modifiedAt)}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span>Created</span>
                                        <span className="text-slate-300">{formatDate(activeNode?.createdAt)}</span>
                                    </div>
                                </div>

                                {/* Ghost File Detection Button */}
                                {ghostFileDetectionEnabled && activeNode?.type === 'directory' && (
                                    <button
                                        onClick={() => handleStartGhostScan(activeNode.path)}
                                        disabled={isGhostScanning || !ollamaInstalled}
                                        className="mt-4 w-full flex items-center justify-center gap-2 px-4 py-3 bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/30 rounded-xl text-purple-300 hover:text-purple-200 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        <Scan className="w-4 h-4" />
                                        <span className="text-sm font-medium">Analyze Ghost Files</span>
                                    </button>
                                )}
                            </div>

                            {/* Preview Section */}
                            {selectedNode && selectedNode.type === 'file' && (
                                <>
                                    {/* Text Preview */}
                                    {previewContent && (
                                        <div className="p-4 border-b border-white/5 bg-gray-900/40">
                                            <div className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-2">Text Preview</div>
                                            <pre className="text-xs text-slate-300 font-mono overflow-auto max-h-40 bg-black/30 p-2 rounded border border-white/5 whitespace-pre-wrap break-all">
                                                {previewContent}
                                            </pre>
                                        </div>
                                    )}
                                    {/* Image Preview */}
                                    {/\.(jpg|jpeg|png|gif|webp)$/i.test(selectedNode.name) && (
                                        <div className="p-4 border-b border-white/5 bg-gray-900/40 flex justify-center">
                                            <img src={toFileUrl(selectedNode.path)} alt="Preview" className="max-h-48 rounded shadow-lg object-contain" onError={(e) => e.currentTarget.style.display = 'none'} />
                                        </div>
                                    )}
                                    {/* Video Preview */}
                                    {/\.(mp4|webm|ogg|mov)$/i.test(selectedNode.name) && (
                                        <div className="p-4 border-b border-white/5 bg-gray-900/40 flex justify-center">
                                            <video controls src={toFileUrl(selectedNode.path)} className="max-h-48 rounded shadow-lg object-contain" />
                                        </div>
                                    )}
                                </>
                            )}

                            <div className="flex-1 overflow-y-auto p-2 scrollbar-thin scrollbar-thumb-white/10 scrollbar-track-transparent">
                                {activeNode?.children && (
                                    <div className="grid gap-1">
                                        {activeNode.children
                                            .sort((a: any, b: any) => b.size - a.size)
                                            .slice(0, 50)
                                            .map((child: any) => (
                                                <div
                                                    key={child.path}
                                                    onClick={() => handleNodeClick(child)}
                                                    className={`group flex items-center gap-3 p-3 rounded-xl cursor-pointer transition-all duration-200 ${selectedNode === child
                                                        ? 'bg-purple-600/20 border border-purple-500/30'
                                                        : 'hover:bg-white/5 border border-transparent'
                                                        }`}
                                                >
                                                    <div className="p-2 bg-black/20 rounded-lg text-slate-400 group-hover:text-purple-400 transition-colors">
                                                        {child.type === 'directory' ? <Folder className="w-4 h-4" /> : getFileIcon(child.name)}
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="text-sm font-medium text-slate-200 truncate group-hover:text-white transition-colors">{child.name}</div>
                                                        <div className="flex items-center gap-2">
                                                            <div className="h-1 flex-1 bg-gray-800 rounded-full overflow-hidden">
                                                                <div
                                                                    className="h-full bg-slate-600 group-hover:bg-purple-500 transition-colors"
                                                                    style={{ width: `${Math.min((child.size / (activeNode.size || 1)) * 100, 100)}%` }}
                                                                />
                                                            </div>
                                                            <div className="text-xs text-slate-500 font-mono whitespace-nowrap">{formatBytes(child.size)}</div>
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                        {activeNode.children.length > 50 && (
                                            <div className="text-center py-4 text-xs text-slate-500 italic">
                                                And {activeNode.children.length - 50} more items...
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
            {/* Settings Modal */}
            {showSettings && (
                <div className="absolute inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center animate-in fade-in duration-200">
                    <div className="w-full max-w-md bg-gray-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between p-6 border-b border-white/5">
                            <h2 className="text-xl font-light text-white flex items-center gap-2">
                                <Settings className="w-5 h-5 text-purple-400" />
                                Settings
                            </h2>
                            <button
                                onClick={() => setShowSettings(false)}
                                className="p-2 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="p-6 space-y-6">
                            <div className="flex items-start gap-4">
                                <div className="p-3 bg-purple-500/10 rounded-xl text-purple-400">
                                    <Ghost className="w-6 h-6" />
                                </div>
                                <div className="flex-1">
                                    <div className="flex items-center justify-between mb-2">
                                        <span className="font-medium text-slate-200">Auto-detect "Ghost" Files</span>
                                        <button
                                            onClick={toggleGhostFileDetection}
                                            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500/50 ${ghostFileDetectionEnabled ? 'bg-purple-600' : 'bg-slate-700'}`}
                                        >
                                            <span
                                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${ghostFileDetectionEnabled ? 'translate-x-6' : 'translate-x-1'}`}
                                            />
                                        </button>
                                    </div>
                                    <p className="text-sm text-slate-400 leading-relaxed">
                                        Automatically identify and suggest removal for "ghost" files (unused dependencies, leftovers, etc.).
                                    </p>

                                    <div className="mt-3 flex items-center gap-2 text-xs">
                                        <span className="text-slate-500">Detector Status:</span>
                                        {ollamaInstalled === null ? (
                                            <span className="text-slate-500 animate-pulse">Checking...</span>
                                        ) : ollamaInstalled ? (
                                            <span className="text-emerald-400 flex items-center gap-1">
                                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                                Active (Ollama found)
                                            </span>
                                        ) : (
                                            <span className="text-amber-400 flex items-center gap-1">
                                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                                                Unavailable (Ollama not found)
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Model Configuration (collapsed by default, shown when ghost detection enabled) */}
                            {ghostFileDetectionEnabled && (
                                <div className="space-y-4 pt-4 border-t border-white/5">
                                    <div className="text-xs text-slate-500 uppercase tracking-widest font-semibold">AI Configuration</div>

                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="block text-xs text-slate-400 mb-1">LLM Model</label>
                                            {renderModelSelect(llmModel, false, (model) => {
                                                setLlmModel(model)
                                                window.ipcRenderer.invoke('ghost:saveSettings', { llmModel: model })
                                            })}
                                        </div>
                                        <div>
                                            <label className="block text-xs text-slate-400 mb-1">VLM Model</label>
                                            {renderModelSelect(vlmModel, true, (model) => {
                                                setVlmModel(model)
                                                window.ipcRenderer.invoke('ghost:saveSettings', { vlmModel: model })
                                            })}
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-3 text-xs">
                                        <span className={ollamaStatus && !ollamaStatus.running ? 'text-amber-400' : 'text-slate-500'}>
                                            {!ollamaStatus
                                                ? 'Reading models from Ollama...'
                                                : ollamaStatus.running
                                                    ? `Ollama v${ollamaStatus.version} · ${ollamaStatus.models.length} model${ollamaStatus.models.length === 1 ? '' : 's'} installed`
                                                    : 'Ollama is not running. Start it to list the installed models.'}
                                        </span>
                                        <button
                                            onClick={refreshOllamaModels}
                                            disabled={loadingModels}
                                            className="flex items-center gap-1.5 px-2 py-1 hover:bg-white/10 border border-white/10 rounded-lg text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-60"
                                            title="Reload the model list from Ollama"
                                        >
                                            <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                                            Refresh
                                        </button>
                                    </div>

                                    <div>
                                        <label className="block text-xs text-slate-400 mb-1">Video Frame Count</label>
                                        <input
                                            type="number"
                                            min="1"
                                            max="30"
                                            value={videoFrameCount}
                                            onChange={(e) => setVideoFrameCount(parseInt(e.target.value) || 10)}
                                            onBlur={() => window.ipcRenderer.invoke('ghost:saveSettings', { videoFrameCount })}
                                            className="w-24 px-3 py-2 bg-black/30 border border-white/10 rounded-lg text-sm text-slate-200 focus:outline-none focus:border-purple-500/50"
                                        />
                                        <span className="ml-2 text-xs text-slate-500">frames to sample for video analysis</span>
                                    </div>

                                    <div>
                                        <label className="block text-xs text-slate-400 mb-1">Importance Scoring Rules</label>
                                        <textarea
                                            value={importanceRules}
                                            onChange={(e) => setImportanceRules(e.target.value)}
                                            onBlur={() => window.ipcRenderer.invoke('ghost:saveSettings', { importanceRules })}
                                            rows={4}
                                            className="w-full px-3 py-2 bg-black/30 border border-white/10 rounded-lg text-xs text-slate-300 font-mono focus:outline-none focus:border-purple-500/50 resize-none"
                                            placeholder="Define rules for importance scoring..."
                                        />
                                    </div>

                                    {/* Cache Management */}
                                    <div className="pt-4 border-t border-white/5">
                                        <div className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-2">Cache Management</div>
                                        <button
                                            onClick={async () => {
                                                if (confirm('Clear all cached file analyses? This will force re-analysis of all files on next scan.')) {
                                                    const result = await window.ipcRenderer.invoke('ghost:clearCache')
                                                    alert(`Cleared ${result.count} cached analyses`)
                                                }
                                            }}
                                            className="w-full px-4 py-2 bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 rounded-lg text-red-300 hover:text-red-200 text-sm transition-all"
                                        >
                                            Clear All Cache
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="p-6 border-t border-white/5 bg-black/20 flex items-center justify-between gap-3">
                            <span className="text-xs text-slate-500 font-mono">
                                SpaceScope{updateInfo ? ` v${updateInfo.currentVersion}` : ''}
                            </span>
                            {updateInfo?.hasUpdate ? (
                                <button
                                    onClick={openReleasePage}
                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-lg text-emerald-300 hover:text-emerald-200 text-xs font-medium transition-colors"
                                >
                                    <Download className="w-3.5 h-3.5" />
                                    Download v{updateInfo.latestVersion}
                                </button>
                            ) : (
                                <button
                                    onClick={checkForUpdate}
                                    disabled={checkingUpdate}
                                    className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-white/10 border border-white/10 rounded-lg text-slate-400 hover:text-slate-200 text-xs transition-colors disabled:opacity-60"
                                    title="Check for updates"
                                >
                                    <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                                    {checkingUpdate
                                        ? 'Checking...'
                                        : updateInfo?.error
                                            ? 'Update check failed - retry'
                                            : updateInfo
                                                ? 'Up to date'
                                                : 'Check for updates'}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )
            }

            {/* Ghost Scanning Modal */}
            {isGhostScanning && (
                <div className="absolute inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center">
                    <div className="w-full max-w-lg bg-gray-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden">
                        <div className="p-8 text-center">
                            <div className="mb-6">
                                <Ghost className="w-16 h-16 mx-auto text-purple-400 animate-pulse" />
                            </div>
                            <h2 className="text-2xl font-light text-white mb-2">Analyzing Files...</h2>
                            <p className="text-slate-400 text-sm mb-6">
                                {ghostScanProgress.status === 'starting'
                                    ? 'Preparing scan...'
                                    : ghostScanProgress.status === 'cancelling'
                                        ? 'Cancelling scan...'
                                        : `Analyzing: ${ghostScanProgress.currentFile || 'Processing...'}`
                                }
                            </p>

                            {/* Progress Bar */}
                            <div className="mb-4">
                                <div className="h-2 bg-gray-800 rounded-full overflow-hidden">
                                    <div
                                        className="h-full bg-gradient-to-r from-purple-600 to-purple-400 transition-all duration-300"
                                        style={{
                                            width: ghostScanProgress.total > 0
                                                ? `${Math.round((ghostScanProgress.current / ghostScanProgress.total) * 100)}%`
                                                : '0%'
                                        }}
                                    />
                                </div>
                                <div className="flex justify-between mt-2 text-xs text-slate-500">
                                    <span>{ghostScanProgress.current} / {ghostScanProgress.total} files</span>
                                    <span>
                                        {ghostScanProgress.total > 0
                                            ? `${Math.round((ghostScanProgress.current / ghostScanProgress.total) * 100)}%`
                                            : '0%'
                                        }
                                    </span>
                                </div>
                            </div>

                            {/* Cancel Button */}
                            <button
                                onClick={handleCancelGhostScan}
                                disabled={ghostScanProgress.status === 'cancelling'}
                                className={`flex items-center justify-center gap-2 mx-auto px-6 py-3 border border-red-500/30 rounded-xl text-sm font-medium transition-all ${ghostScanProgress.status === 'cancelling'
                                    ? 'bg-gray-700/50 text-gray-400 cursor-not-allowed'
                                    : 'bg-red-600/20 hover:bg-red-600/30 text-red-300 hover:text-red-200'
                                    }`}
                            >
                                <Square className="w-4 h-4" />
                                <span>{ghostScanProgress.status === 'cancelling' ? 'Cancelling...' : 'Cancel Scan'}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Scan Results Modal */}
            {showResults && scanResults.length > 0 && (
                <div className="absolute inset-0 z-[200] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
                    <div className="w-full max-w-5xl h-[85vh] bg-gray-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden flex flex-col">
                        <div className="flex items-center justify-between p-6 border-b border-white/5">
                            <div>
                                <h2 className="text-xl font-light text-white flex items-center gap-2">
                                    <Ghost className="w-5 h-5 text-purple-400" />
                                    Scan Results
                                </h2>
                                <p className="text-xs text-slate-500 mt-1">{scanResults.length} files analyzed</p>
                            </div>
                            <button
                                onClick={() => setShowResults(false)}
                                className="p-2 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Table Header */}
                        <div className="px-6 py-3 border-b border-white/5 bg-black/20 grid grid-cols-12 gap-4 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                            <button
                                onClick={() => {
                                    if (sortField === 'name') setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
                                    else { setSortField('name'); setSortOrder('asc') }
                                }}
                                className="col-span-4 text-left hover:text-white transition-colors flex items-center gap-1"
                            >
                                File Name {sortField === 'name' && (sortOrder === 'asc' ? '↑' : '↓')}
                            </button>
                            <button
                                onClick={() => {
                                    if (sortField === 'importance') setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
                                    else { setSortField('importance'); setSortOrder('asc') }
                                }}
                                className="col-span-2 text-left hover:text-white transition-colors flex items-center gap-1"
                            >
                                Importance {sortField === 'importance' && (sortOrder === 'asc' ? '↑' : '↓')}
                            </button>
                            <button
                                onClick={() => {
                                    if (sortField === 'size') setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
                                    else { setSortField('size'); setSortOrder('desc') }
                                }}
                                className="col-span-2 text-left hover:text-white transition-colors flex items-center gap-1"
                            >
                                Size {sortField === 'size' && (sortOrder === 'asc' ? '↑' : '↓')}
                            </button>
                            <button
                                onClick={() => {
                                    if (sortField === 'modifiedAt') setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
                                    else { setSortField('modifiedAt'); setSortOrder('desc') }
                                }}
                                className="col-span-2 text-left hover:text-white transition-colors flex items-center gap-1"
                            >
                                Modified {sortField === 'modifiedAt' && (sortOrder === 'asc' ? '↑' : '↓')}
                            </button>
                            <div className="col-span-2 text-left">Summary</div>
                        </div>

                        {/* Table Body */}
                        <div className="flex-1 overflow-y-auto">
                            {[...scanResults]
                                .sort((a, b) => {
                                    let comparison = 0
                                    switch (sortField) {
                                        case 'name':
                                            comparison = a.name.localeCompare(b.name)
                                            break
                                        case 'importance':
                                            comparison = a.importance - b.importance
                                            break
                                        case 'size':
                                            comparison = a.size - b.size
                                            break
                                        case 'modifiedAt':
                                            comparison = a.modifiedAt - b.modifiedAt
                                            break
                                    }
                                    return sortOrder === 'asc' ? comparison : -comparison
                                })
                                .map((file, idx) => (
                                    <div
                                        key={file.id || idx}
                                        className="px-6 py-3 border-b border-white/5 hover:bg-white/5 transition-colors grid grid-cols-12 gap-4 items-center"
                                    >
                                        <div className="col-span-4 text-sm text-slate-200 truncate font-mono" title={file.name}>
                                            {file.name}
                                        </div>
                                        <div className="col-span-2">
                                            <div className="flex items-center gap-2">
                                                <div
                                                    className="h-1.5 flex-1 bg-gray-800 rounded-full overflow-hidden"
                                                    title={`${file.importance}%`}
                                                >
                                                    <div
                                                        className={`h-full rounded-full ${file.importance < 30 ? 'bg-red-500' :
                                                            file.importance < 60 ? 'bg-amber-500' :
                                                                'bg-emerald-500'
                                                            }`}
                                                        style={{ width: `${file.importance}%` }}
                                                    />
                                                </div>
                                                <span className="text-xs text-slate-400 font-mono w-8">{file.importance}</span>
                                            </div>
                                        </div>
                                        <div className="col-span-2 text-sm text-slate-400 font-mono">
                                            {formatBytes(file.size)}
                                        </div>
                                        <div className="col-span-2 text-xs text-slate-500">
                                            {new Date(file.modifiedAt).toLocaleDateString()}
                                        </div>
                                        <div className="col-span-2 relative group">
                                            <div className="text-xs text-slate-500 truncate cursor-help">
                                                {file.summary?.slice(0, 30) || '-'}...
                                            </div>
                                            {/* Hover tooltip - positioned to the left to avoid clipping */}
                                            <div className="absolute z-[9999] invisible group-hover:visible opacity-0 group-hover:opacity-100 transition-opacity duration-150 top-0 right-full mr-2 w-72 p-3 bg-gray-900 border border-white/20 rounded-lg shadow-2xl text-xs text-slate-200 whitespace-pre-wrap max-h-64 overflow-y-auto pointer-events-none">
                                                {file.summary || 'No summary'}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                        </div>
                    </div>
                </div>
            )}
        </div >
    )
}

export default App

import { useState } from 'react'
import { SunburstChart } from './components/SunburstChart'
import { ChevronRight, Folder, ArrowLeft, Trash2, ExternalLink, FileText, Film, Image as ImageIcon, Music, ChevronLeft } from 'lucide-react'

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

function App() {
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
            <div className="drag-region h-10 w-full bg-gray-900/50 flex items-center justify-center border-b border-white/5 backdrop-blur-sm" style={{ WebkitAppRegion: 'drag' } as any}>
                <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">SpaceScope</span>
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
                                            <img src={`file://${selectedNode.path}`} alt="Preview" className="max-h-48 rounded shadow-lg object-contain" onError={(e) => e.currentTarget.style.display = 'none'} />
                                        </div>
                                    )}
                                    {/* Video Preview */}
                                    {/\.(mp4|webm|ogg|mov)$/i.test(selectedNode.name) && (
                                        <div className="p-4 border-b border-white/5 bg-gray-900/40 flex justify-center">
                                            <video controls src={`file://${selectedNode.path}`} className="max-h-48 rounded shadow-lg object-contain" />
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
        </div>
    )
}

export default App

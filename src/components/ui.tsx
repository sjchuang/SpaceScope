import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
    Folder, FileText, Film, Image as ImageIcon, Music, Archive, FileCode, File, Files,
    X, CheckCircle2, AlertTriangle, Info,
} from 'lucide-react'
import type { TreeNode } from '../types'
import { fileKind } from '../lib/format'
import { importanceColor } from './Sunburst'

// ---------------------------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------------------------

interface ModalProps {
    title: ReactNode
    subtitle?: ReactNode
    onClose?: () => void
    /** Tailwind max-width class of the dialog */
    width?: string
    children: ReactNode
    footer?: ReactNode
    testId?: string
}

export function Modal({ title, subtitle, onClose, width = 'max-w-lg', children, footer, testId }: ModalProps) {
    const dialogRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        // Keyboard users land inside the dialog, and Escape closes it
        dialogRef.current?.focus()
        if (!onClose) return
        const onKey = (e: KeyboardEvent) => {
            // An open menu inside the dialog closes first
            if (e.key === 'Escape' && !document.querySelector('[data-popover]')) { e.stopPropagation(); onClose() }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [onClose])

    return (
        <div
            className="absolute inset-0 z-[100] flex items-center justify-center bg-black/65 backdrop-blur-sm p-6 modal-backdrop"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                data-testid={testId}
                className={`w-full ${width} max-h-full flex flex-col rounded-2xl border border-white/10 bg-[#0e1422] shadow-2xl outline-none modal-panel`}
            >
                <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-white/5">
                    <div className="min-w-0">
                        <h2 className="text-lg font-semibold text-white flex items-center gap-2">{title}</h2>
                        {subtitle && <p className="text-xs text-slate-400 mt-1">{subtitle}</p>}
                    </div>
                    {onClose && (
                        <button onClick={onClose} className="icon-button -mr-2 -mt-1" aria-label="Close">
                            <X className="w-5 h-5" />
                        </button>
                    )}
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
                {footer && <div className="px-6 py-4 border-t border-white/5 bg-black/20 rounded-b-2xl">{footer}</div>}
            </div>
        </div>
    )
}

// ---------------------------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------------------------

type ToastKind = 'success' | 'error' | 'info'
interface Toast { id: number, kind: ToastKind, message: string }

const ToastContext = createContext<(kind: ToastKind, message: string) => void>(() => { })

export function useToast() {
    return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<Toast[]>([])
    const nextId = useRef(1)

    const push = useCallback((kind: ToastKind, message: string) => {
        const id = nextId.current++
        setToasts(current => [...current.slice(-2), { id, kind, message }])
        // Errors stay longer: they usually need reading twice
        window.setTimeout(() => setToasts(current => current.filter(t => t.id !== id)), kind === 'error' ? 7000 : 4000)
    }, [])

    const icons = { success: CheckCircle2, error: AlertTriangle, info: Info }
    const colors = { success: 'text-emerald-400', error: 'text-rose-400', info: 'text-sky-400' }

    return (
        <ToastContext.Provider value={push}>
            {children}
            <div className="absolute top-[100px] left-1/2 -translate-x-1/2 z-[300] flex flex-col items-center gap-2 pointer-events-none" role="status" aria-live="polite">
                {toasts.map(toast => {
                    const Icon = icons[toast.kind]
                    return (
                        <div key={toast.id} data-testid="toast" className="toast pointer-events-auto flex items-start gap-3 max-w-xl rounded-xl border border-white/10 bg-[#141b2d] px-4 py-3 shadow-2xl">
                            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${colors[toast.kind]}`} />
                            <span className="text-sm text-slate-100 whitespace-pre-line break-words">{toast.message}</span>
                            <button onClick={() => setToasts(current => current.filter(t => t.id !== toast.id))} className="text-slate-500 hover:text-white -mr-1">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                    )
                })}
            </div>
        </ToastContext.Provider>
    )
}

// ---------------------------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------------------------

export function NodeIcon({ node, className = 'w-4 h-4' }: { node: Pick<TreeNode, 'name' | 'type' | 'aggregate'>, className?: string }) {
    if (node.type === 'directory') return <Folder className={`${className} text-violet-300`} />
    if (node.aggregate) return <Files className={`${className} text-slate-500`} />
    const icons = {
        image: <ImageIcon className={`${className} text-pink-300`} />,
        video: <Film className={`${className} text-rose-300`} />,
        audio: <Music className={`${className} text-amber-300`} />,
        archive: <Archive className={`${className} text-orange-300`} />,
        code: <FileCode className={`${className} text-sky-300`} />,
        document: <FileText className={`${className} text-emerald-300`} />,
        other: <File className={`${className} text-slate-400`} />,
    }
    return icons[fileKind(node.name)]
}

/** Importance score as a small coloured pill */
export function ScoreChip({ score, title }: { score: number, title?: string }) {
    const color = importanceColor(score)
    return (
        <span
            title={title}
            className="inline-flex items-center justify-center min-w-[2.1rem] px-1.5 h-5 rounded-md text-[11px] font-semibold tabular-nums"
            style={{ color, backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 35%, transparent)` }}
        >
            {score}
        </span>
    )
}

export function Spinner({ className = 'w-4 h-4' }: { className?: string }) {
    return <span className={`inline-block rounded-full border-2 border-violet-400/25 border-t-violet-400 animate-spin ${className}`} />
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean, onChange: (value: boolean) => void, disabled?: boolean, label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            disabled={disabled}
            onClick={() => onChange(!checked)}
            className={`relative shrink-0 w-11 h-6 rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${checked ? 'bg-violet-500' : 'bg-slate-700'}`}
        >
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
        </button>
    )
}

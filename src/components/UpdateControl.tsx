import { Download, Loader2, RefreshCw, RotateCw } from 'lucide-react'
import { api } from '../api'
import { useT } from '../i18n'
import type { UpdateInfo } from '../types'

interface UpdateControlProps {
    update: UpdateInfo
    /** Where it sits: a small pill in the title bar, or a button in the settings footer */
    variant: 'pill' | 'button'
    onRetry: () => void
}

/**
 * The one control for a new version. The app downloads it in the background, so all that is
 * left for the user is to restart. Builds that cannot replace themselves link to the download page.
 */
export function UpdateControl({ update, variant, onRetry }: UpdateControlProps) {
    const t = useT()
    const version = update.latestVersion || ''
    const base = variant === 'pill'
        ? 'flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium transition-colors'
        : 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors'
    const green = 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-300'
    const quiet = 'bg-white/5 border-white/10 text-slate-300 cursor-default'
    const amber = 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 text-amber-300'

    if (!update.inApp) {
        return (
            <button onClick={() => api.openReleasePage()} className={`${base} ${green}`} data-testid="update-control" data-stage="link"
                title={t('update.tooltip', { latest: version, current: update.currentVersion })}>
                <Download className="w-3.5 h-3.5" />{t('update.available', { version })}
            </button>
        )
    }

    if (update.stage === 'ready') {
        return (
            <button onClick={() => api.installUpdate()} className={`${base} ${green}`} data-testid="update-control" data-stage="ready"
                title={t('update.restartTooltip', { latest: version, current: update.currentVersion })}>
                <RotateCw className="w-3.5 h-3.5" />{t('update.restart', { version })}
            </button>
        )
    }

    if (update.stage === 'installing') {
        return (
            <span className={`${base} ${quiet}`} data-testid="update-control" data-stage="installing">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />{t('update.installing')}
            </span>
        )
    }

    if (update.stage === 'downloading') {
        return (
            <span className={`${base} ${quiet} relative overflow-hidden`} data-testid="update-control" data-stage="downloading"
                title={t('update.downloadingTooltip', { latest: version })}>
                <span className="absolute inset-y-0 left-0 bg-emerald-500/20 transition-[width] duration-300" style={{ width: `${update.percent}%` }} />
                <Loader2 className="relative w-3.5 h-3.5 animate-spin" />
                <span className="relative tabular-nums">{t('update.downloading', { version, percent: update.percent })}</span>
            </span>
        )
    }

    // A new version exists but fetching it did not work out
    return (
        <button onClick={onRetry} className={`${base} ${amber}`} data-testid="update-control" data-stage="failed" title={update.error}>
            <RefreshCw className="w-3.5 h-3.5" />{t('update.retry', { version })}
        </button>
    )
}

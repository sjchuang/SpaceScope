import { useState } from 'react'
import { FolderOpen, HardDrive, Home, Monitor, FileText, Download, Image as ImageIcon, History, X } from 'lucide-react'
import type { AppInfo, ScanProgress } from '../types'
import { formatBytes, formatNumber } from '../lib/format'
import { useT, useLocale } from '../i18n'
import { Spinner } from './ui'
import iconUrl from '../../assets/icon.svg'

interface WelcomeProps {
    info: AppInfo
    recent: string[]
    onPick: () => void
    onOpen: (path: string) => void
    onForget: (path: string) => void
}

const PLACE_ICONS: Record<string, typeof Home> = {
    home: Home, desktop: Monitor, documents: FileText, downloads: Download, pictures: ImageIcon, drive: HardDrive,
}

export function Welcome({ info, recent, onPick, onOpen, onForget }: WelcomeProps) {
    const t = useT()
    const [dragging, setDragging] = useState(false)

    return (
        <div
            className={`flex-1 overflow-y-auto welcome-bg ${dragging ? 'is-dragging' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={() => setDragging(false)}
            data-testid="welcome"
        >
            <div className="min-h-full flex flex-col items-center justify-center px-8 py-10">
                <img src={iconUrl} alt="" className="w-24 h-24 mb-6 drop-shadow-[0_12px_40px_rgba(139,92,246,0.35)]" draggable={false} />
                <h1 className="text-4xl font-semibold tracking-tight text-white">SpaceScope</h1>
                <p className="mt-3 text-slate-400 text-center max-w-xl leading-relaxed">{t('welcome.tagline')}</p>

                <button onClick={onPick} className="primary-button mt-8 px-7 py-3.5 text-base" data-testid="pick-folder">
                    <FolderOpen className="w-5 h-5" />
                    {t('welcome.choose')}
                </button>
                <p className="mt-3 text-xs text-slate-500">{t('welcome.dropHint')}</p>

                <div className="mt-10 w-full max-w-3xl grid gap-6 md:grid-cols-2">
                    <section>
                        <h2 className="section-label mb-2">{t('welcome.places')}</h2>
                        <div className="grid gap-1">
                            {info.places.map(place => {
                                const Icon = PLACE_ICONS[place.id] || FolderOpen
                                return (
                                    <button key={place.path} onClick={() => onOpen(place.path)} className="list-row text-left" title={place.path}>
                                        <Icon className="w-4 h-4 text-violet-300 shrink-0" />
                                        <span className="text-sm text-slate-200 truncate">
                                            {place.id === 'drive' ? t('place.drive', { path: place.path }) : t(`place.${place.id}` as 'place.home')}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                    </section>

                    <section>
                        <h2 className="section-label mb-2">{t('welcome.recent')}</h2>
                        {recent.length === 0 ? (
                            <p className="text-sm text-slate-500 px-3 py-2">{t('welcome.noRecent')}</p>
                        ) : (
                            <div className="grid gap-1">
                                {recent.map(folder => (
                                    <div key={folder} className="group relative">
                                        <button onClick={() => onOpen(folder)} className="list-row w-full text-left pr-9" title={folder}>
                                            <History className="w-4 h-4 text-slate-400 shrink-0" />
                                            <span className="text-sm text-slate-200 truncate" dir="rtl" style={{ textAlign: 'left' }}>
                                                {/* dir=rtl keeps the end of long paths visible; the mark keeps the text itself left-to-right */}
                                                {'\u200E' + folder}
                                            </span>
                                        </button>
                                        <button
                                            onClick={() => onForget(folder)}
                                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-500 hover:text-white hover:bg-white/10 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                                            title={t('welcome.forget')}
                                        >
                                            <X className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            </div>
        </div>
    )
}

export function ScanOverlay({ path, progress, onCancel }: { path: string, progress: ScanProgress | null, onCancel: () => void }) {
    const t = useT()
    const locale = useLocale()
    return (
        <div className="flex-1 flex flex-col items-center justify-center px-8 welcome-bg" data-testid="scanning">
            <div className="relative w-28 h-28 mb-8">
                <div className="absolute inset-0 rounded-full border-4 border-violet-500/15" />
                <div className="absolute inset-0 rounded-full border-4 border-transparent border-t-violet-400 animate-spin" />
                <div className="absolute inset-4 rounded-full border-4 border-transparent border-t-fuchsia-400/70 animate-spin [animation-duration:1.6s] [animation-direction:reverse]" />
            </div>
            <h2 className="text-xl font-medium text-white">{t('scan.title')}</h2>
            <p className="mt-1 text-sm text-violet-300 font-mono max-w-xl truncate">{path}</p>

            <div className="mt-6 flex gap-8 text-center">
                <div>
                    <div className="text-2xl font-semibold text-white tabular-nums">{formatBytes(progress?.bytes || 0)}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{t('scan.size')}</div>
                </div>
                <div>
                    <div className="text-2xl font-semibold text-white tabular-nums">{formatNumber(progress?.files || 0, locale)}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{t('scan.files')}</div>
                </div>
                <div>
                    <div className="text-2xl font-semibold text-white tabular-nums">{formatNumber(progress?.dirs || 0, locale)}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{t('scan.folders')}</div>
                </div>
            </div>

            <p className="mt-5 h-4 text-xs text-slate-500 font-mono max-w-2xl truncate">
                {progress?.currentPath || <Spinner className="w-3 h-3" />}
            </p>
            <button onClick={onCancel} className="secondary-button mt-6" data-testid="cancel-scan">{t('common.cancel')}</button>
        </div>
    )
}

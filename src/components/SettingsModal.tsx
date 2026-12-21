import { useEffect, useState } from 'react'
import { Settings, RefreshCw, Download, Sparkles, Languages, Info } from 'lucide-react'
import type { GhostSettings, OllamaStatus, Preferences, UpdateInfo } from '../types'
import { api } from '../api'
import { useT } from '../i18n'
import { Modal, Toggle, useToast } from './ui'

interface SettingsModalProps {
    version: string
    preferences: Preferences
    ghostEnabled: boolean
    ollama: OllamaStatus | null
    update: UpdateInfo | null
    checkingUpdate: boolean
    onPreferences: (changes: Partial<Preferences>) => void
    onRefreshOllama: () => Promise<void>
    onCheckUpdate: () => void
    onCacheCleared: () => void
    onClose: () => void
}

export function SettingsModal(props: SettingsModalProps) {
    const { version, preferences, ghostEnabled, ollama, update, checkingUpdate, onPreferences, onRefreshOllama, onCheckUpdate, onCacheCleared, onClose } = props
    const t = useT()
    const toast = useToast()
    const [settings, setSettings] = useState<GhostSettings | null>(null)
    const [refreshing, setRefreshing] = useState(false)

    useEffect(() => {
        api.getGhostSettings().then(setSettings).catch(() => { })
        onRefreshOllama()
    }, [])

    const save = async (changes: Partial<GhostSettings>) => {
        setSettings(current => current ? { ...current, ...changes } : current)
        try {
            await api.saveGhostSettings(changes)
        } catch {
            toast('error', t('toast.saveFailed'))
        }
    }

    const refresh = async () => {
        setRefreshing(true)
        await onRefreshOllama()
        setRefreshing(false)
    }

    const clearCache = async () => {
        const result = await api.clearGhostCache()
        onCacheCleared()
        toast('success', t('toast.cacheCleared', { count: result.count }))
    }

    const modelSelect = (value: string, visionOnly: boolean, onSelect: (model: string) => void, testId: string) => {
        const installed = ollama?.models || []
        // Only narrow to vision models when Ollama tells us which ones they are
        const candidates = visionOnly && installed.some(m => m.vision) ? installed.filter(m => m.vision) : installed
        const known = candidates.some(m => m.name === value)
        return (
            <select value={value} onChange={(e) => onSelect(e.target.value)} className="field" data-testid={testId}>
                {!known && <option value={value}>{value}{ollama?.running ? ` — ${t('settings.notInstalled')}` : ''}</option>}
                {candidates.map(m => (
                    <option key={m.name} value={m.name}>{m.name} ({(m.size / 1024 ** 3).toFixed(1)} GB)</option>
                ))}
            </select>
        )
    }

    const ollamaLine = !ollama
        ? t('settings.ollamaChecking')
        : ollama.running
            ? t('settings.ollamaRunning', { version: ollama.version || '?', count: ollama.models.length })
            : ollama.installed ? t('settings.ollamaStopped') : t('settings.ollamaMissing')

    return (
        <Modal
            title={<><Settings className="w-5 h-5 text-violet-300" />{t('settings.title')}</>}
            onClose={onClose}
            width="max-w-xl"
            testId="settings"
            footer={
                <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-500 flex items-center gap-1.5" data-testid="version">
                        <Info className="w-3.5 h-3.5" />SpaceScope v{version}
                    </span>
                    {update?.hasUpdate ? (
                        <button onClick={() => api.openReleasePage()} className="primary-button !bg-emerald-600 hover:!bg-emerald-500 text-xs px-3 py-1.5">
                            <Download className="w-3.5 h-3.5" />{t('update.download', { version: update.latestVersion || '' })}
                        </button>
                    ) : (
                        <button onClick={onCheckUpdate} disabled={checkingUpdate} className="secondary-button text-xs px-3 py-1.5" data-testid="check-update">
                            <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                            {checkingUpdate ? t('update.checking')
                                : update?.error ? t('update.failed')
                                    : update?.latestVersion ? t('update.upToDate') : t('update.check')}
                        </button>
                    )}
                </div>
            }
        >
            <div className="p-6 space-y-7">
                <section>
                    <h3 className="section-label flex items-center gap-2 mb-3"><Languages className="w-3.5 h-3.5" />{t('settings.language')}</h3>
                    <select
                        value={preferences.language}
                        onChange={(e) => onPreferences({ language: e.target.value as Preferences['language'] })}
                        className="field"
                        data-testid="language"
                    >
                        <option value="auto">{t('settings.languageAuto')}</option>
                        <option value="en">English</option>
                        <option value="zh-TW">繁體中文</option>
                    </select>
                </section>

                <section>
                    <h3 className="section-label flex items-center gap-2 mb-3"><Sparkles className="w-3.5 h-3.5" />{t('settings.ghost')}</h3>
                    <div className="flex items-start gap-4">
                        <div className="flex-1">
                            <div className="text-sm font-medium text-slate-100">{t('settings.ghostToggle')}</div>
                            <p className="text-xs text-slate-400 mt-1 leading-relaxed">{t('settings.ghostHelp')}</p>
                        </div>
                        <Toggle checked={ghostEnabled} onChange={(value) => onPreferences({ ghostEnabled: value })} label={t('settings.ghostToggle')} />
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] border border-white/5 px-3 py-2">
                        <span className={`text-xs flex items-center gap-2 ${ollama && !ollama.running ? 'text-amber-300' : 'text-slate-400'}`} data-testid="ollama-status">
                            <span className={`w-1.5 h-1.5 rounded-full ${!ollama ? 'bg-slate-500' : ollama.running ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                            {ollamaLine}
                        </span>
                        <button onClick={refresh} disabled={refreshing} className="chip-button" title={t('settings.refreshModels')}>
                            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />{t('common.refresh')}
                        </button>
                    </div>

                    {ghostEnabled && settings && (
                        <div className="mt-4 space-y-4">
                            <div className="grid grid-cols-2 gap-3">
                                <label className="block">
                                    <span className="field-label">{t('settings.llm')}</span>
                                    {modelSelect(settings.llmModel, false, (model) => save({ llmModel: model }), 'llm-model')}
                                </label>
                                <label className="block">
                                    <span className="field-label">{t('settings.vlm')}</span>
                                    {modelSelect(settings.vlmModel, true, (model) => save({ vlmModel: model }), 'vlm-model')}
                                </label>
                            </div>

                            <div className="flex items-start gap-4">
                                <div className="flex-1">
                                    <div className="text-sm text-slate-100">{t('settings.images')}</div>
                                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{t('settings.imagesHelp')}</p>
                                </div>
                                <Toggle checked={settings.analyzeImages} onChange={(value) => save({ analyzeImages: value })} label={t('settings.images')} />
                            </div>

                            <label className="block">
                                <span className="field-label">{t('settings.rules')}</span>
                                <textarea
                                    value={settings.importanceRules}
                                    onChange={(e) => setSettings({ ...settings, importanceRules: e.target.value })}
                                    onBlur={() => save({ importanceRules: settings.importanceRules })}
                                    rows={3}
                                    placeholder={t('settings.rulesPlaceholder')}
                                    className="field resize-none text-xs leading-relaxed"
                                />
                                <span className="text-[11px] text-slate-500 mt-1 block">{t('settings.rulesHelp')}</span>
                            </label>

                            <div className="flex items-center justify-between gap-4">
                                <p className="text-xs text-slate-400 leading-relaxed">{t('settings.cacheHelp')}</p>
                                <button onClick={clearCache} className="chip-button is-danger shrink-0" data-testid="clear-cache">{t('settings.clearCache')}</button>
                            </div>
                        </div>
                    )}
                </section>
            </div>
        </Modal>
    )
}

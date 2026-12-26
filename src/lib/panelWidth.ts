// How wide the conversation panel may be. It sits beside the chart and the details panel, so it
// can only take what those two do not need.

export const MIN_PANEL_WIDTH = 300
/** The details panel (380) and the narrowest useful chart */
const RESERVED = 380 + 264
const STORAGE_KEY = 'expertWidth'

export function maxPanelWidth(windowWidth: number): number {
    return Math.max(MIN_PANEL_WIDTH, windowWidth - RESERVED)
}

export function clampPanelWidth(width: number, windowWidth: number): number {
    return Math.round(Math.min(maxPanelWidth(windowWidth), Math.max(MIN_PANEL_WIDTH, width)))
}

/** CSS width. The limit is part of it, so a wide panel gives way when the window gets smaller, and comes back */
export function panelWidthCss(width: number | null): string {
    return width === null
        ? 'clamp(300px, 34vw, 440px)'
        : `clamp(${MIN_PANEL_WIDTH}px, ${width}px, calc(100vw - ${RESERVED}px))`
}

export function parsePanelWidth(stored: string | null): number | null {
    const width = Number(stored)
    return Number.isFinite(width) && width >= MIN_PANEL_WIDTH ? width : null
}

export const loadPanelWidth = () => parsePanelWidth(localStorage.getItem(STORAGE_KEY))

export function savePanelWidth(width: number | null): void {
    if (width === null) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, String(width))
}

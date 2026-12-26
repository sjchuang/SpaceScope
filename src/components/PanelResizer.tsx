import { useRef, useState, type RefObject } from 'react'
import { useT } from '../i18n'
import { MIN_PANEL_WIDTH, clampPanelWidth, maxPanelWidth, panelWidthCss } from '../lib/panelWidth'

interface PanelResizerProps {
    panel: RefObject<HTMLElement>
    /** null is the automatic width */
    width: number | null
    onChange: (width: number | null) => void
}

/** The right edge of a panel: drag it, or use the arrow keys; double-click for the automatic width */
export function PanelResizer({ panel, width, onChange }: PanelResizerProps) {
    const t = useT()
    const drag = useRef<{ x: number, from: number, width: number | null } | null>(null)
    const [active, setActive] = useState(false)

    const currentWidth = () => panel.current?.getBoundingClientRect().width ?? MIN_PANEL_WIDTH

    const finish = () => {
        const result = drag.current?.width
        drag.current = null
        setActive(false)
        if (result != null) onChange(result)
    }

    return (
        <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('expert.resize')}
            aria-valuemin={MIN_PANEL_WIDTH}
            aria-valuemax={maxPanelWidth(window.innerWidth)}
            aria-valuenow={clampPanelWidth(width ?? Math.min(440, window.innerWidth * 0.34), window.innerWidth)}
            tabIndex={0}
            title={t('expert.resize')}
            className={`panel-resizer ${active ? 'is-active' : ''}`}
            data-testid="expert-resize"
            // Dragging must not select the text of the conversation
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { x: e.clientX, from: currentWidth(), width: null }
                setActive(true)
            }}
            onPointerMove={(e) => {
                if (!drag.current || !panel.current || e.clientX === drag.current.x && drag.current.width === null) return
                drag.current.width = clampPanelWidth(drag.current.from + e.clientX - drag.current.x, window.innerWidth)
                // Straight to the element: a long conversation is not drawn again for every pixel
                panel.current.style.width = panelWidthCss(drag.current.width)
            }}
            onLostPointerCapture={finish}
            onDoubleClick={() => onChange(null)}
            onKeyDown={(e) => {
                if (e.altKey || e.ctrlKey || e.metaKey) return
                const step = e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0
                if (!step) return
                e.preventDefault()
                onChange(clampPanelWidth(currentWidth() + step, window.innerWidth))
            }}
        />
    )
}

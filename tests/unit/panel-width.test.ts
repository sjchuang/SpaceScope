import { describe, expect, it } from 'vitest'
import { clampPanelWidth, maxPanelWidth, panelWidthCss, parsePanelWidth } from '../../src/lib/panelWidth'

describe('conversation panel width', () => {
    it('stays between the minimum and what the chart and details leave over', () => {
        expect(clampPanelWidth(500.4, 1600)).toBe(500)
        expect(clampPanelWidth(50, 1600)).toBe(300)
        expect(clampPanelWidth(5000, 1600)).toBe(956)
    })

    it('never goes below the minimum, even in the smallest window', () => {
        expect(maxPanelWidth(940)).toBe(300)
        expect(clampPanelWidth(600, 940)).toBe(300)
    })

    it('ignores a stored width that makes no sense', () => {
        for (const bad of [null, '', 'wide', '-5', '120', 'Infinity']) expect(parsePanelWidth(bad)).toBeNull()
        expect(parsePanelWidth('520')).toBe(520)
    })

    it('gives way in CSS when the window shrinks', () => {
        expect(panelWidthCss(520)).toBe('clamp(300px, 520px, calc(100vw - 644px))')
        expect(panelWidthCss(null)).toContain('34vw')
    })
})

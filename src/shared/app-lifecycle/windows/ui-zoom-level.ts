/** Chromium's zoom-level base: one level step multiplies rendered size by this. */
export const UI_ZOOM_BASE = 1.2

export const UI_ZOOM_STEP = 0.5
export const UI_ZOOM_MIN = -3
export const UI_ZOOM_MAX = 5

export type UIZoomDirection = 'in' | 'out' | 'reset'
/** Set when the command came from Ctrl+wheel or pinch (`zoom-changed`); absent for keyboard and menu commands. */
export type UIZoomCommandSource = 'wheel'

export function setUIZoomLevelIfChanged(
  target: { getZoomLevel(): number; setZoomLevel(level: number): void },
  level: number
): void {
  // Chromium can round-trip a level through its zoom factor with a small error.
  if (Math.abs(target.getZoomLevel() - level) > 1e-6) {
    target.setZoomLevel(level)
  }
}

export function clampUIZoomLevel(level: number): number {
  if (!Number.isFinite(level)) {
    return 0
  }
  return Math.max(UI_ZOOM_MIN, Math.min(UI_ZOOM_MAX, level))
}

export function stepUIZoomLevel(current: number, direction: UIZoomDirection): number {
  if (direction === 'reset') {
    return 0
  }
  const next = direction === 'in' ? current + UI_ZOOM_STEP : current - UI_ZOOM_STEP
  return clampUIZoomLevel(next)
}

/** CSS pixels × zoom factor = window DIP; convert for traffic lights, OS cursor positions and guest viewports. */
export function uiZoomFactorFromLevel(level: number): number {
  return UI_ZOOM_BASE ** level
}

export function zoomLevelToPercent(level: number): number {
  return Math.round(100 * uiZoomFactorFromLevel(level))
}

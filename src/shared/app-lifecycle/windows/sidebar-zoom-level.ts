import { UI_ZOOM_MAX, UI_ZOOM_MIN, uiZoomFactorFromLevel } from './ui-zoom-level'

/** Undefined means the sidebar follows UI zoom, which is how profiles from before this setting load. */
export function normalizeSidebarZoomLevel(level: unknown): number | undefined {
  if (typeof level !== 'number' || !Number.isFinite(level)) {
    return undefined
  }
  return Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, level))
}

/** The CSS zoom that brings a sidebar inside a page at `pageLevel` to its own level. */
export function sidebarZoomRatio(sidebarLevel: number | undefined, pageLevel: number): number {
  return sidebarLevel === undefined ? 1 : uiZoomFactorFromLevel(sidebarLevel - pageLevel)
}

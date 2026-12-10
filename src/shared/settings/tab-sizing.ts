/** auto keeps Orca's own layout; fit, shrink and fixed mirror VS Code's workbench.editor.tabSizing. */
export type TabSizingMode = 'auto' | 'fit' | 'shrink' | 'fixed'

export const TAB_SIZING_MODES: readonly TabSizingMode[] = ['auto', 'fit', 'shrink', 'fixed']
// Orca's pill floor and cap. TAB_PILL_MIN_WIDTH_PX mirrors the floor, so a profile that never changed Tab Sizing
// keeps the layout main renders.
export const DEFAULT_TAB_MIN_WIDTH = 88
export const DEFAULT_TAB_MAX_WIDTH = 220
export const TAB_WIDTH_LOWER_BOUND = 60
export const TAB_WIDTH_UPPER_BOUND = 800

/** Mirrors VS Code's workbench.editor.tabSizing; optional so older profiles read as auto 88–220px. */
export type TabSizingSettings = {
  tabSizing?: TabSizingMode
  tabSizingMinWidth?: number
  tabSizingMaxWidth?: number
}

/** What buildDefaultSettings() spreads in: the layout an untouched profile reads. */
export const DEFAULT_TAB_SIZING: Required<TabSizingSettings> = {
  tabSizing: 'auto',
  tabSizingMinWidth: DEFAULT_TAB_MIN_WIDTH,
  tabSizingMaxWidth: DEFAULT_TAB_MAX_WIDTH
}

export type TabSizing = {
  mode: TabSizingMode
  minWidth: number
  maxWidth: number
}

function clampWidth(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.round(Math.min(TAB_WIDTH_UPPER_BOUND, Math.max(TAB_WIDTH_LOWER_BOUND, value)))
}

function isTabSizingMode(value: unknown): value is TabSizingMode {
  return TAB_SIZING_MODES.some((mode) => mode === value)
}

export function normalizeTabSizingMode(value: unknown): TabSizingMode {
  return isTabSizingMode(value) ? value : 'auto'
}

// Settings sync from older/newer peers, so tolerate missing or out-of-range values and keep max >= min.
export function normalizeTabSizing(
  settings:
    | { tabSizing?: unknown; tabSizingMinWidth?: unknown; tabSizingMaxWidth?: unknown }
    | null
    | undefined
): TabSizing {
  const minWidth = clampWidth(settings?.tabSizingMinWidth, DEFAULT_TAB_MIN_WIDTH)
  const maxWidth = Math.max(
    minWidth,
    clampWidth(settings?.tabSizingMaxWidth, DEFAULT_TAB_MAX_WIDTH)
  )
  return { mode: normalizeTabSizingMode(settings?.tabSizing), minWidth, maxWidth }
}

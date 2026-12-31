/** Narrowest each column gets while Bots sits in its own column. */
export const SIDEBAR_BOTS_COLUMN_MIN_WIDTH = 180
export const SIDEBAR_PROJECTS_COLUMN_MIN_WIDTH = 240
/** Narrowest the whole sidebar gets with both columns: their minimums, the divider and some slack. */
export const SIDEBAR_COLUMNS_MIN_WIDTH = 440
/** Twice the one-column maximum, so each column can be as wide as the sidebar could be before. */
export const SIDEBAR_COLUMNS_MAX_WIDTH = 1000
export const DEFAULT_SIDEBAR_BOTS_COLUMN_SHARE = 0.5
/** Width left for the terminal, chat or editor before the sidebar is drawn narrower than saved. */
export const SIDEBAR_COLUMNS_MIN_WORKBENCH_WIDTH = 480
/** Extra room needed to go back to two columns, so a window sized at the limit does not flip. */
export const SIDEBAR_COLUMNS_RETURN_SLACK = 16

const MIN_BOTS_COLUMN_SHARE = 0.1
const MAX_BOTS_COLUMN_SHARE = 0.9

/** A saved two-column sidebar width in px, or null for the default of twice the one-column width. */
export function normalizeSidebarColumnsWidth(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return Math.min(SIDEBAR_COLUMNS_MAX_WIDTH, Math.max(SIDEBAR_COLUMNS_MIN_WIDTH, Math.round(value)))
}

/** Bots' saved share of the two-column width, or null for an even split. */
export function normalizeSidebarBotsColumnShare(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value >= 1) {
    return null
  }
  return Math.min(MAX_BOTS_COLUMN_SHARE, Math.max(MIN_BOTS_COLUMN_SHARE, value))
}

/** The two-column width to draw when none was saved: each column as wide as the one column was. */
export function defaultSidebarColumnsWidth(oneColumnWidth: number): number {
  return Math.min(
    SIDEBAR_COLUMNS_MAX_WIDTH,
    Math.max(SIDEBAR_COLUMNS_MIN_WIDTH, oneColumnWidth * 2)
  )
}

/** Keeps both columns at their minimum width; a sidebar too narrow for both splits evenly. */
export function clampSidebarBotsColumnShare(share: number, totalWidth: number): number {
  const min = SIDEBAR_BOTS_COLUMN_MIN_WIDTH / totalWidth
  const max = 1 - SIDEBAR_PROJECTS_COLUMN_MIN_WIDTH / totalWidth
  return min > max ? 0.5 : Math.min(max, Math.max(min, share))
}

export type SidebarColumnsDraw = {
  /** Whether Bots is drawn in its own column right now. */
  twoColumn: boolean
  /** The sidebar width to draw; the saved widths are not changed. */
  width: number
  /** The widest the sidebar may be dragged to right now. */
  maxWidth: number
}

/**
 * How to draw the sidebar when Bots may have its own column.
 * `room` is the width the sidebar can take while the workbench keeps its minimum; null when the window width is unknown.
 */
export function resolveSidebarColumnsDraw({
  wanted,
  wasTwoColumn,
  columnsWidth,
  oneColumnWidth,
  oneColumnMinWidth,
  oneColumnMaxWidth,
  room
}: {
  /** The sections allow two columns: Bots is shown and open, with Projects or Threads beside it. */
  wanted: boolean
  wasTwoColumn: boolean
  columnsWidth: number | null
  oneColumnWidth: number
  oneColumnMinWidth: number
  oneColumnMaxWidth: number
  room: number | null
}): SidebarColumnsDraw {
  const limit = room ?? Infinity
  const needed = SIDEBAR_COLUMNS_MIN_WIDTH + (wasTwoColumn ? 0 : SIDEBAR_COLUMNS_RETURN_SLACK)
  if (wanted && limit >= needed) {
    const maxWidth = Math.min(SIDEBAR_COLUMNS_MAX_WIDTH, Math.floor(limit))
    const saved = columnsWidth ?? defaultSidebarColumnsWidth(oneColumnWidth)
    return { twoColumn: true, width: Math.min(saved, maxWidth), maxWidth }
  }
  // One column: the usual width, drawn narrower only while the window cannot fit it.
  const maxWidth = Math.min(oneColumnMaxWidth, Math.max(oneColumnMinWidth, Math.floor(limit)))
  return { twoColumn: false, width: Math.min(oneColumnWidth, maxWidth), maxWidth }
}

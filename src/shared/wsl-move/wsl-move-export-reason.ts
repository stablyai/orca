/** Which saved state kept a move from starting. Telemetry sends these as they are. */
export const WSL_MOVE_EXPORT_REASON_VALUES = [
  /** One pane's saved terminal history: damaged, over a move's limit, or not copied to its spool. */
  'history_unreadable',
  'history_too_large',
  'history_read_failed',
  /** The window's saved scrollback of all tabs together. */
  'scrollback_over_limit',
  /** No project can move: its saved tabs, rows a move can't carry, or an export that failed. */
  'saved_tabs_blocked',
  'unsupported_rows',
  'projects_blocked',
  /** Found only once the terminals were paused. */
  'changed_after_pause',
  'export_failed',
  'other'
] as const

export type WslMoveExportReason = (typeof WSL_MOVE_EXPORT_REASON_VALUES)[number]

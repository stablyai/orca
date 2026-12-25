// Layout-owner build: a main-owned pane's view attaches to main's terminal; it never starts one.

/** Built only from these fields: an attach cannot carry a command, env, launch or resume. */
export type PaneAttachRequest = {
  worktreeId: string
  tabId: string
  leafId: string
  cols: number
  rows: number
  initiallyHidden?: true
}

/** What main holds for the pane once any start of it settled. None of these is an error. */
export type PaneAttachMiss =
  | { state: 'sleeping' | 'held' | 'failed'; reason?: string }
  /** The pane's start ran and its terminal is gone; nothing runs it again but a user act. */
  | { state: 'exited'; exitCode?: number }
  /** Main holds the pane and no start was asked for yet. */
  | { state: 'unstarted' }
  /** Main does not hold the pane. */
  | { state: 'unknown' }

export type PaneAttachReply<Terminal> = { state: 'attached'; terminal: Terminal } | PaneAttachMiss

export type PaneAttach<Terminal> = (
  request: PaneAttachRequest
) => Promise<PaneAttachReply<Terminal>>

const REQUEST_FIELDS = new Set(['worktreeId', 'tabId', 'leafId', 'cols', 'rows', 'initiallyHidden'])

/** The attach a view asked for, or null for one that names anything else (a start field). */
export function parsePaneAttachRequest(value: unknown): PaneAttachRequest | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const fields: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  if (Object.keys(fields).some((key) => !REQUEST_FIELDS.has(key))) {
    return null
  }
  const { worktreeId, tabId, leafId, cols, rows, initiallyHidden } = fields
  if (
    typeof worktreeId !== 'string' ||
    typeof tabId !== 'string' ||
    typeof leafId !== 'string' ||
    typeof cols !== 'number' ||
    typeof rows !== 'number' ||
    (initiallyHidden !== undefined && initiallyHidden !== true)
  ) {
    return null
  }
  return {
    worktreeId,
    tabId,
    leafId,
    cols,
    rows,
    ...(initiallyHidden ? { initiallyHidden } : {})
  }
}

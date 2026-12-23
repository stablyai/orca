import type { ExecutionHostId } from '../../execution-host/execution-host'
import { isWebTerminalSurfaceTabId, toWebTerminalSurfaceTabId } from '../terminal-surface-id'

/** Window ownership and mounted panes both use the desktop mirror ID for paired terminals. */
export function windowTabIdForTerminalReveal(tabId: string, paired: boolean): string {
  return paired && !isWebTerminalSurfaceTabId(tabId) ? toWebTerminalSurfaceTabId(tabId) : tabId
}

/** Use stable pane IDs: paired-server handles exist only on that server. */
export type TerminalPaneRevealTarget = {
  worktreeId: string
  tabId: string
  leafId: string | null
  /** The host that owns the worktree, for when the same id is known on more than one host. */
  executionHostId: ExecutionHostId | null
}

export type TerminalPaneRevealRequest = TerminalPaneRevealTarget & { requestId: string }

export type TerminalPaneRevealReply = { requestId: string; revealed: boolean }

/** Whether the window selected the requested terminal tab and pane. */
export type RuntimeTerminalReveal = TerminalPaneRevealTarget & { navigated: boolean }

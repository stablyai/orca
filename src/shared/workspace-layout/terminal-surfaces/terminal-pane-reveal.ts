import type { ExecutionHostId } from '../../execution-host/execution-host'

/** Use stable pane IDs: paired-server handles exist only on that server. */
export type TerminalPaneRevealTarget = {
  worktreeId: string
  tabId: string
  leafId: string | null
  /** The host that owns the worktree, for when the same id is known on more than one host. */
  executionHostId: ExecutionHostId | null
}

/** Without a tab, the window shows the workspace as it last left it. */
export type TerminalRevealTarget = Omit<TerminalPaneRevealTarget, 'tabId'> & { tabId?: string }

// 只有指定窗口确认的请求禁止转发，命令行可以经工作区转到独立标签窗口。
export type TerminalPaneRevealPayload = TerminalRevealTarget & { requireOwner?: true }

export type TerminalPaneRevealRequest = TerminalPaneRevealPayload & { requestId: string }

export type TerminalPaneRevealReply = { requestId: string; revealed: boolean }

/** `navigated` is true only once a window shows the pane, or the workspace when no tab was named. */
export type RuntimeTerminalReveal = TerminalRevealTarget & { navigated: boolean }

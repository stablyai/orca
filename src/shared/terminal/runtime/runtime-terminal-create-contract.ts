import type { TerminalLaunchResult } from '../../agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { StartupCwdFallback } from '../../shell/launch/startup-cwd-fallback'
import type { TerminalOscLinkRange } from '../links/terminal-osc-link-ranges'

export type TerminalColdRestore = {
  scrollback: string
  cwd: string
  cols?: number
  rows?: number
  shellPositionAnsi?: string
  oscLinks?: TerminalOscLinkRange[]
}

export type RuntimeTerminalCreate = TerminalLaunchResult & {
  coldRestore?: TerminalColdRestore
  handle: string
  /** Host-owned PTY incarnation used to fence remote identity observations. */
  incarnationId?: string | null
  tabId?: string
  paneKey?: string | null
  ptyId?: string | null
  worktreeId: string
  title: string | null
  executionHostId?: ExecutionHostId
  hostPlatform?: NodeJS.Platform
  surface?: 'background' | 'visible'
  warning?: string
  agentSessionDisposition?: 'created' | 'adopted'
  isReattach?: true
  /** Host-internal: `reconcileExisting` adopted a retained PTY. Excluded from the RPC result. */
  reconciledExisting?: true
  /** Spawn process identity for host-internal ownership proof. */
  processId?: number
  /** Host-internal: the requested folder was gone, so the process started at the workspace root. */
  startupCwdFallback?: StartupCwdFallback
  /** Host-internal saved-folder decision; excluded by RPC result projection. */
  savedStartupCwd?: string
}

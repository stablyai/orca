import type * as AgentSessionResume from '../../agent-session/lifecycle/agent-session-resume'
import type { TerminalLaunchResult } from '../../agent-session/lifecycle/agent-session-resume'
import type { StartupCommandDelivery } from '../../agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { StartupCwdFallback } from '../../shell/launch/startup-cwd-fallback'
import type { TerminalOscLinkRange } from '../links/terminal-osc-link-ranges'

export type RuntimeTerminalPresentation = 'background' | 'focused'

type RuntimeTerminalCreateBaseRequestPayload = {
  requestId: string
  worktreeId?: string
  afterTabId?: string
  targetGroupId?: string
  command?: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  launchConfig?: AgentSessionResume.SleepingAgentLaunchConfig
  resumeProviderSession?: AgentSessionResume.AgentProviderSessionMetadata
  launchToken?: string
  launchAgent?: TuiAgent
  trustWorktreeId?: string
  viewMode?: 'terminal' | 'chat'
  startupCommandDelivery?: StartupCommandDelivery
  title?: string
  activate?: boolean
  presentation?: RuntimeTerminalPresentation
  surfaceOwner?: false
  /** Windows shell the created tab spawns AS, instead of the host default. */
  shellOverride?: string
  parentSessionId?: string
  parentSessionTitle?: string
  parentSessionKeepOpen?: true
}

export type RuntimeTerminalCreateRequestPayload =
  | (RuntimeTerminalCreateBaseRequestPayload & { source?: undefined })
  | (RuntimeTerminalCreateBaseRequestPayload & {
      worktreeId: string
      source: 'runtime-session'
    })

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
  parentSessionId?: string | null
  parentSessionTitle?: string | null
  executionHostId?: ExecutionHostId
  hostPlatform?: NodeJS.Platform
  surface?: 'background' | 'visible'
  warning?: string
  agentSessionDisposition?: 'created' | 'adopted'
  isReattach?: true
  /** Spawn process identity for host-internal ownership proof. */
  processId?: number
  /** Host-internal: the requested folder was gone, so the process started at the workspace root. */
  startupCwdFallback?: StartupCwdFallback
  /** Host-internal saved-folder decision; excluded by RPC result projection. */
  savedStartupCwd?: string
}

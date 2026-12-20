import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'

/** Restart a terminal pane's agent in place: resume its conversation, or start it fresh. */
export type PaneAgentRestartMode = 'resume' | 'fresh'

export type PaneAgentRestartRefusal =
  /** The agent has no resumable conversation here (no session id, or no resume support). */
  | 'no_resume'
  /** Another pane already runs that conversation. */
  | 'held_elsewhere'
  /** The agent is suspended (Ctrl+Z) in this pane and still holds the conversation. */
  | 'suspended'
  /** The pane is not open in a window that can restart it. */
  | 'pane_unavailable'
  /** No launch command could be built for this agent on this host. */
  | 'no_launch_command'
  | 'failed'

export type PaneAgentRestartRequest = {
  paneKey: string
  /** The terminal the host resolved for this pane; a window whose pane now runs another one refuses. */
  expectedPtyId?: string
  mode: PaneAgentRestartMode
  /** The agent the chat showed; used when the pane's own status no longer names one. */
  agent: string
  sessionId: string | null
  transcriptPath: string | null
  /** The host's saved recipe for `sessionId`, used when the pane itself no longer knows how it was launched. */
  launchConfig?: SleepingAgentLaunchConfig
}

export type PaneAgentRestartResult = { ok: true } | { ok: false; reason: PaneAgentRestartRefusal }

/** What the host renderer answers a relayed restart with. */
export type PaneAgentRestartReply = { requestId: string; result: PaneAgentRestartResult }

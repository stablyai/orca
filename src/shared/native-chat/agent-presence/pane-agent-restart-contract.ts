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
  /** The terminal the restart was meant for; absent from older hosts, which restart whatever the pane runs. */
  expectedTerminal?: PaneAgentRestartTerminal
  /** The chat watchdog's restart, refused once the pane is shown as a terminal again. */
  onlyInChatView?: true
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

/** A pane's terminal when its restart was asked for: its pty, or null for one that verifiably ended. */
export type PaneAgentRestartTerminal = { ptyId: string | null }

/** The pane as the restarter finds it right before stopping anything. */
export type PaneAgentRestartTarget = {
  /** The pty the pane reports, or null when it reports none. */
  ptyId: string | null
  /** A shell is running in the pane. */
  live: boolean
  /** A restart of the pane's own has not got its new terminal yet. */
  restartPending: boolean
}

/** Whether the pane still holds the terminal the restart was meant for. A pane whose own restart is still
 *  pending, that runs another pty, or that runs one again after the meant one ended, does not. */
export function paneHoldsRestartTerminal(
  expected: PaneAgentRestartTerminal | undefined,
  pane: PaneAgentRestartTarget
): boolean {
  if (!expected) {
    return true
  }
  if (pane.restartPending) {
    return false
  }
  return expected.ptyId === null ? !pane.live : !pane.ptyId || pane.ptyId === expected.ptyId
}

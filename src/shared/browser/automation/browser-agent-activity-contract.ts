// Main owns which pages an agent drives, where it is about to act and the viewport it set; renderers only draw them.
import type { BrowserViewportOverride } from '../workspaces/browser-workspace-types'

export const BROWSER_AGENT_ACTIVITY_CHANNEL = 'browser:agentActivity'
export const BROWSER_AGENT_CURSOR_CHANNEL = 'browser:agentCursor'
export const BROWSER_AGENT_CURSOR_ARRIVED_CHANNEL = 'browser:agentCursorArrived'
export const BROWSER_AGENT_VIEWPORT_CHANNEL = 'browser:agentViewportApplied'

export type BrowserAgentActivityEvent = {
  browserPageId: string
  worktreeId: string | null
  active: boolean
  /** Set while an SSH host's orca CLI drives the page through the desktop browser bridge. */
  controllerHostLabel?: string
  /** The chat whose agent sent the command; absent for older CLIs, remote hosts and terminal agents. */
  agentSessionId?: string
  /** Host-scoped activity identifier for this active window; absent when inactive or from older hosts. */
  activityId?: string
}

/** Where the agent is about to act, in the page's CSS px. */
export type BrowserAgentPointerPoint = {
  x: number
  y: number
  viewportWidth: number
  viewportHeight: number
  /** A press follows at this point. */
  press: boolean
  /** Host-scoped activity identifier matching the active window that emitted this point. */
  activityId?: string
}

export type BrowserAgentCursorEvent = BrowserAgentPointerPoint & {
  browserPageId: string
  sequence: number
  /** Main waits for `BROWSER_AGENT_CURSOR_ARRIVED_CHANNEL` with this sequence before acting. */
  awaitsArrival: boolean
}

/** The page's agent-set viewport as main holds it, or null; the pane sizes its box to it. */
export type BrowserAgentViewportEvent = {
  browserPageId: string
  override: BrowserViewportOverride | null
}

import type { ActivityMarks } from '../activity-marks/activity-mark-patch'

export type AgentAttentionTurn = {
  stateStartedAt: number
  quiet?: true
  lastAssistantMessage?: string | null
  state?: string
  sessionBoundary?: boolean
  restoredUnconfirmed?: boolean
  stateHistory?: readonly { startedAt: number }[]
}

/** A session-boundary idle restates the turn it displaced, so it keeps that turn's identity instead of its arrival time. */
export function agentAttentionTurnAt(entry: AgentAttentionTurn): number {
  if (entry.state !== 'done' || entry.sessionBoundary !== true) {
    return entry.stateStartedAt
  }
  return entry.stateHistory?.at(-1)?.startedAt ?? 0
}

/** Whether a pane's settled turn has been explicitly cleared by the host's Clear cutoff. */
export function isWindowlessAgentCleared(
  entry: AgentAttentionTurn,
  marks: Pick<ActivityMarks, 'activityClearedAtByPaneKey'>,
  paneKey: string
): boolean {
  const clearedAt = entry.state === 'done' ? marks.activityClearedAtByPaneKey[paneKey] : undefined
  if (clearedAt === undefined) {
    return false
  }
  const turnAt = agentAttentionTurnAt(entry)
  // For a fresh session-boundary idle (turnAt === 0), compare against its own arrival so old clears don't hide it.
  return clearedAt >= (turnAt > 0 ? turnAt : entry.stateStartedAt)
}

/** Whether a pane is unread under the host's marks when no desktop window publishes verdicts. */
export function isWindowlessAgentUnread(
  entry: AgentAttentionTurn,
  marks: Pick<ActivityMarks, 'acknowledgedAgentsByPaneKey' | 'manuallyUnreadTurnsByPaneKey'>,
  paneKey: string
): boolean {
  if (entry.quiet === true && !entry.lastAssistantMessage) {
    return false
  }
  if (entry.restoredUnconfirmed === true) {
    return false
  }
  const turnAt = agentAttentionTurnAt(entry)
  const readAt = marks.acknowledgedAgentsByPaneKey[paneKey] ?? 0
  if (turnAt <= readAt) {
    return false
  }
  return entry.state !== 'working' || marks.manuallyUnreadTurnsByPaneKey[paneKey] === turnAt
}

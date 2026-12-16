export type AgentAttentionTurn = {
  stateStartedAt: number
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

/** The host's unread rule with no desktop window: a settled turn newer than the last read. */
export function isAgentTurnUnread(entry: AgentAttentionTurn, readAt = 0): boolean {
  return entry.state !== 'working' && agentAttentionTurnAt(entry) > readAt
}

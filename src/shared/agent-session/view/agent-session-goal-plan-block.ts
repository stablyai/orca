import type { AgentJournalThreadGoalStatus } from '../journal/agent-session-journal-types'

/** Leaving Plan mode only reaches Codex with the next turn, so the copy must not promise an immediate start. */
export const AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY =
  'Plan mode blocks automatic execution. Exit Plan mode to allow this goal to run on your next message.'

/** Codex suppresses a goal's automatic continuation while Plan mode is active. The goal stays
 *  active between turns, so the banner must say why it is not starting instead of showing a bare
 *  Active label. */
export function agentSessionGoalBlockedByPlanMode(
  options: readonly {
    id: string
    settable?: boolean
    kind?: { type: string; currentValue?: unknown }
  }[],
  goalStatus: AgentJournalThreadGoalStatus,
  runningTurn: boolean
): boolean {
  if (goalStatus !== 'active' || runningTurn) {
    return false
  }
  const mode = options.find((entry) => entry.id === 'interactionMode')
  return mode?.settable !== false && mode?.kind?.type === 'select' && mode.kind.currentValue === 'plan'
}

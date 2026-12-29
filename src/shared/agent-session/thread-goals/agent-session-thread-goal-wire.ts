// What a client sends to change a structured session's thread goal (`agentSession.threadGoal`).

/** Longest inline provider objective, measured in Unicode code points. */
export const AGENT_SESSION_THREAD_GOAL_OBJECTIVE_MAX_LENGTH = 4000

export function isAgentSessionThreadGoalObjectiveTooLong(objective: string): boolean {
  if (objective.length <= AGENT_SESSION_THREAD_GOAL_OBJECTIVE_MAX_LENGTH) {
    return false
  }
  let count = 0
  for (const _ of objective) {
    if (++count > AGENT_SESSION_THREAD_GOAL_OBJECTIVE_MAX_LENGTH) {
      return true
    }
  }
  return false
}

/** set activates the replacement objective without opening a separate turn. */
export type AgentSessionThreadGoalChange =
  | { kind: 'set'; objective: string }
  | {
      kind: 'status'
      status: 'active' | 'paused'
      /** Host-only: change only a goal Codex still reports in this status. */
      onlyFrom?: 'usageLimited'
    }
  | { kind: 'clear' }

export type AgentSessionThreadGoalResult = { change: AgentSessionThreadGoalChange['kind'] }

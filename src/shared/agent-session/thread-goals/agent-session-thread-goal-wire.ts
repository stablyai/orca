// What a client sends to change a structured session's thread goal (`agentSession.threadGoal`).

/** Codex app-server limits inline objectives to 4000 Unicode code points. */
export const AGENT_SESSION_THREAD_GOAL_OBJECTIVE_MAX_LENGTH = 4000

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

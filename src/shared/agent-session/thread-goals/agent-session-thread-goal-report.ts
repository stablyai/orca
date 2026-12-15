import {
  agentSessionGoalCheckDisplay,
  type AgentSessionGoalDisplay
} from './agent-session-goal-check-display'
import type { AgentSessionThreadGoalChange } from './agent-session-thread-goal-wire'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../options/protocol/agent-session-options-result'

/** What clears a goal only the agent's own /goal changes. */
export const AGENT_OWNED_THREAD_GOAL_CLEAR_COMMAND = '/goal clear'

/** The message an agent-owned goal change sends; null when the agent's /goal has no such command. */
export function agentOwnedThreadGoalCommand(
  change: AgentSessionThreadGoalChange,
  agentResumes: boolean
): string | null {
  if (change.kind === 'clear') {
    return AGENT_OWNED_THREAD_GOAL_CLEAR_COMMAND
  }
  return agentResumes && change.kind === 'status' && change.status === 'active'
    ? '/goal resume'
    : null
}

export type AgentSessionThreadGoalReport = {
  goal: AgentSessionGoalDisplay | null
  /** False for an agent-owned /goal: clear goes through the agent's command and there is no pause. */
  hostChanges: boolean
}

/** Null unless the host advertises goal changes, or reports a goal the agent's own /goal set. */
export function agentSessionThreadGoalReport(args: {
  journalItems: readonly Pick<AgentJournalRenderItem, 'sequence' | 'body' | 'agentId'>[]
  support: AgentSessionOptionsResult['threadGoal']
  reported: AgentSessionOptionsResult['reportedThreadGoal']
  journalEpoch?: string | null
}): AgentSessionThreadGoalReport | null {
  const { journalItems, support, reported, journalEpoch } = args
  const report = support ?? reported
  if (report === undefined) {
    return null
  }
  // Loaded rows reach the live head and outrank older whole-journal goal evidence.
  const floor =
    report.contextFloor && (!journalEpoch || report.contextFloor.epoch === journalEpoch)
      ? report.contextFloor.sequence
      : 0
  const fallback = report.current
    ? {
        ...report.current,
        ...(report.continues ? { continues: true as const } : {}),
        ...(report.continuedAt !== undefined ? { continuedAt: report.continuedAt } : {})
      }
    : null
  const goal = agentSessionGoalCheckDisplay(fallback, journalItems, floor)
  const hostChanges = support !== undefined
  return !hostChanges && goal === null ? null : { goal, hostChanges }
}

import type { AgentSessionTurnRetryKind } from '../../agent-session/agent-session-turn-activity-wire'
import type { AgentSessionUsageLimit } from '../../agent-session/failures/agent-session-usage-limit'
import { structuralValuesEqualIgnoringUndefined } from '../../collections/structural-value-equality'
import type { AgentStatusState } from '../contracts/agent-status-types'
import type { AgentTurnOutcome } from './agent-turn-outcome'

/** Main agent state, distinct from the row’s child-folded state (a settled main agent with live children still reads working).
 * Persisted and carried on every wire; preserve the shape. */
export type AgentMainAgentStatus = {
  state: AgentStatusState
  /** Latest finished-turn verdict, only while done; a new turn clears it. Provider-reported, inferred cancellation, or host-observed end.
   * Absent means unknown: never infer success from plain Stop, because older providers omit interrupt flags. */
  outcome?: AgentTurnOutcome
  /** On a `failure` outcome: what the provider said failed. */
  failure?: AgentTurnFailure
  /** A user’s Stop is ending the working turn. Structured hosts publish it; readers display it without storing it. */
  stopping?: true
  /** Why the working turn is retrying its model provider. Older hosts omit it. */
  retrying?: AgentSessionTurnRetryKind
  /** The host watches Claude's transcript for the end of a shell this idle lead waits on. Older hosts omit it. */
  shellEndWatched?: true
  /** Live notification hint for this failed turn only. */
  limitSwitchRegistered?: true
  /** When the main agent’s state began (ms); the row’s stateStartedAt dates its combined state and can differ while children run. */
  stateStartedAt: number
}

/** A main agent whose turn just ended in failure. */
export function failedMainAgentStatus(): AgentMainAgentStatus {
  return { state: 'done', outcome: 'failure', stateStartedAt: Date.now() }
}

/** A failed turn in the provider's own words: its error type (Claude's `rate_limit`) and message. */
export type AgentTurnFailure = {
  error: string
  message?: string
  resetsAt?: number
  usageLimit?: AgentSessionUsageLimit
}

/** The main agent's own state where the row carries one; older rows only have the combined state. */
export function mainAgentState(row: {
  state: AgentStatusState
  mainAgent?: AgentMainAgentStatus
}): AgentStatusState {
  return row.mainAgent?.state ?? row.state
}

/** When the main agent's current done state began, naming the turn it finished; undefined unless done. */
export function mainAgentDoneAt(row: {
  state: AgentStatusState
  stateStartedAt: number
  mainAgent?: AgentMainAgentStatus
}): number | undefined {
  const lead = row.mainAgent ?? row
  return lead.state === 'done' ? lead.stateStartedAt : undefined
}

export function mainAgentStatusEqual(
  a: AgentMainAgentStatus | undefined,
  b: AgentMainAgentStatus | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.state === b.state &&
    a.outcome === b.outcome &&
    a.failure?.error === b.failure?.error &&
    a.failure?.message === b.failure?.message &&
    a.failure?.resetsAt === b.failure?.resetsAt &&
    structuralValuesEqualIgnoringUndefined(a.failure?.usageLimit, b.failure?.usageLimit) &&
    a.stopping === b.stopping &&
    a.retrying === b.retrying &&
    a.shellEndWatched === b.shellEndWatched &&
    a.limitSwitchRegistered === b.limitSwitchRegistered &&
    a.stateStartedAt === b.stateStartedAt
  )
}

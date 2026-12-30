import type { AgentStatusEntry, AgentType } from './agent-status-types'
import { isClaudeLeadAwaitingWatchedShell } from '../lifecycle/agent-lead-status-fold'

/** Retain explicit status past this threshold so silent hook streams decay working dots back to active. */
export const AGENT_STATUS_STALE_AFTER_MS = 30 * 60 * 1000

/** Hydrated nonterminal rows stay unverifiable throughout retention; missing exit evidence must not let the live window end them. */
export const AGENT_STATUS_HYDRATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Use the authority's evidence clock, comparable only on that machine; reconnect restamps updatedAt and must not extend freshness. */
export function agentStatusAuthorityObservedAt(
  entry: Pick<AgentStatusEntry, 'updatedAt' | 'evidenceObservedAt'>
): number {
  return entry.evidenceObservedAt ?? entry.updatedAt
}

/** Measure mirrored age by replica-local receipt, never host stamps minus local now. Local observations use this machine's authority clock; see the decay rule in agent-status-observation.ts. */
export function agentStatusEvidenceObservedAt(
  entry: Pick<AgentStatusEntry, 'updatedAt' | 'evidenceObservedAt' | 'mirroredEvidenceReceivedAt'>
): number {
  return entry.mirroredEvidenceReceivedAt ?? agentStatusAuthorityObservedAt(entry)
}

/** When the agent was last active: when its status was observed, which a renewal of the evidence clock keeps at the
 *  last hook's own time (a replayed hook arrives late). A mirrored row uses this machine's receipt of that observation. */
export function agentStatusLastActivityAt(
  entry: Pick<AgentStatusEntry, 'evidenceObservedAt' | 'observation'> &
    Partial<Pick<AgentStatusEntry, 'mirroredEvidenceReceivedAt' | 'mirroredActivityReceivedAt'>>,
  lastHookAt: number
): number {
  return entry.mirroredEvidenceReceivedAt !== undefined
    ? (entry.mirroredActivityReceivedAt ?? entry.mirroredEvidenceReceivedAt)
    : (entry.observation?.observedAt ?? entry.evidenceObservedAt ?? lastHookAt)
}

type MirroredEvidenceClocks = Pick<
  AgentStatusEntry,
  'updatedAt' | 'evidenceObservedAt' | 'mirroredEvidenceReceivedAt' | 'mirroredActivityReceivedAt'
> &
  Partial<Pick<AgentStatusEntry, 'observation'>>

/** Stamp local receipt to avoid host-clock skew. Carry the first locally stamped receipt for repeated observations so snapshots cannot extend quiet-pane freshness; never trust another machine's receipt stamp.
 *  The activity receipt likewise moves only when the observation itself is new, not when a renewal moves the evidence clock. */
export function withMirroredEvidenceReceipt<T extends MirroredEvidenceClocks>(
  entry: T,
  existing: MirroredEvidenceClocks | undefined,
  now: number
): T & { mirroredEvidenceReceivedAt: number; mirroredActivityReceivedAt: number } {
  const receivedAt =
    existing?.mirroredEvidenceReceivedAt !== undefined &&
    agentStatusAuthorityObservedAt(existing) === agentStatusAuthorityObservedAt(entry)
      ? existing.mirroredEvidenceReceivedAt
      : now
  const activityReceivedAt =
    existing?.mirroredActivityReceivedAt !== undefined &&
    observedAtOf(existing) === observedAtOf(entry)
      ? existing.mirroredActivityReceivedAt
      : now
  return {
    ...entry,
    mirroredEvidenceReceivedAt: receivedAt,
    mirroredActivityReceivedAt: activityReceivedAt
  }
}

function observedAtOf(entry: MirroredEvidenceClocks): number {
  return entry.observation?.observedAt ?? agentStatusAuthorityObservedAt(entry)
}

export function isFreshNonDoneAgentStatus(
  entry:
    | Pick<
        AgentStatusEntry,
        | 'state'
        | 'updatedAt'
        | 'evidenceObservedAt'
        | 'mirroredEvidenceReceivedAt'
        | 'restoredUnconfirmed'
        | 'structuredHostOwned'
        | 'mainAgent'
      >
    | undefined,
  now = Date.now(),
  staleAfterMs = AGENT_STATUS_STALE_AFTER_MS
): boolean {
  // Why: an unconfirmed hydrated row may describe a turn that ended while no receiver was up; never fresh.
  return Boolean(entry && entry.state !== 'done' && isAgentStatusFresh(entry, now, staleAfterMs))
}

/** Child evidence can remain live beneath a parent whose own turn is already done. */
export function isAgentStatusFresh(
  entry: Pick<
    AgentStatusEntry,
    | 'updatedAt'
    | 'evidenceObservedAt'
    | 'mirroredEvidenceReceivedAt'
    | 'restoredUnconfirmed'
    | 'structuredHostOwned'
  > &
    Partial<Pick<AgentStatusEntry, 'state' | 'workingMode' | 'mainAgent'>> & {
      agentType?: AgentType | null
    },
  now = Date.now(),
  staleAfterMs = AGENT_STATUS_STALE_AFTER_MS
): boolean {
  return (
    entry.restoredUnconfirmed !== true &&
    (entry.structuredHostOwned === true ||
      isClaudeLeadAwaitingWatchedShell(entry) ||
      now - agentStatusEvidenceObservedAt(entry) <= staleAfterMs)
  )
}

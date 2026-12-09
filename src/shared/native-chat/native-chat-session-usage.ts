import {
  contextTokensFromUsage,
  readBillableTurnSpend,
  type AgentSessionContextUsage,
  type AgentSessionCumulativeSpend,
  type AgentSessionJournalSpend,
  type AgentSessionTokenUsage
} from '../agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import { readAgentJournalTurn } from '../agent-session/lifecycle/records/agent-session-turn-record'

const MAX_CUMULATIVE_SESSIONS = 200

export type NativeChatSessionCumulativeUsage = AgentSessionCumulativeSpend

export type SessionCumulativeUsageInput = {
  journalItems: readonly AgentJournalRenderItem[]
  latestTurn?: AgentJournalTurnLifecycle | null
  turnId?: string | null
  liveContextUsage?: AgentSessionContextUsage | null
  /** Whole-journal settled spend snapshot from the host options read. */
  journalSpend?: AgentSessionJournalSpend | null
}

type RetainedTurnUsage = {
  usage: AgentSessionTokenUsage
  capturedAt: number
  fromTurnSpend: boolean
  sequence: number | null
  settled: boolean
}

type SessionUsageTrack = {
  epoch: string | null
  byTurn: Map<string, RetainedTurnUsage>
  lastBaseline: AgentSessionJournalSpend | null
}

type BaselineCoverage = {
  baseline: AgentSessionCumulativeSpend | null
  settledThroughSequence: number
  countedTurnIds: ReadonlySet<string> | null
}

function resolveBaselineCoverage(
  journalSpend: AgentSessionJournalSpend | null | undefined
): BaselineCoverage {
  const baseline = journalSpend?.settled ?? null
  if (!baseline || baseline.turnsCounted <= 0 || baseline.totalTokens <= 0) {
    return { baseline: null, settledThroughSequence: 0, countedTurnIds: null }
  }
  const ids = journalSpend?.countedTurnIds
  return {
    baseline,
    settledThroughSequence: journalSpend?.settledThroughSequence ?? 0,
    countedTurnIds: ids !== undefined ? new Set(ids) : null
  }
}

function isTurnCoveredByBaseline(
  turnId: string,
  entry: RetainedTurnUsage,
  coverage: BaselineCoverage
): boolean {
  if (!coverage.baseline) {
    return false
  }
  if (coverage.countedTurnIds !== null) {
    return coverage.countedTurnIds.has(turnId)
  }
  return (
    coverage.settledThroughSequence > 0 &&
    entry.settled &&
    entry.sequence !== null &&
    entry.sequence <= coverage.settledThroughSequence
  )
}

function readObservedTurnUsage(
  usage: AgentSessionContextUsage | null | undefined,
  fallbackAt = 0
): { usage: AgentSessionTokenUsage; capturedAt: number; fromTurnSpend: boolean } | null {
  const parsed = readBillableTurnSpend(usage)
  if (!parsed) {
    return null
  }
  const fromTurnSpend = Boolean(usage?.turnSpend)
  const estimateAt = usage?.used?.kind === 'estimate' ? usage.used.capturedAt : null
  const spendAt =
    typeof usage?.turnSpendCapturedAt === 'number' && Number.isFinite(usage.turnSpendCapturedAt)
      ? usage.turnSpendCapturedAt
      : null
  // Order spend strictly by its own capture timestamp, never `window.capturedAt` or `/context` reports.
  const capturedAt = fromTurnSpend
    ? (spendAt ?? estimateAt ?? fallbackAt)
    : (estimateAt ?? fallbackAt)
  return { usage: parsed, capturedAt, fromTurnSpend }
}

function isSubagentItem(item: AgentJournalRenderItem): boolean {
  return Boolean(item.agentId || item.parentAgentId)
}

function shouldReplaceTurnUsage(
  existing: RetainedTurnUsage | undefined,
  incoming: RetainedTurnUsage
): boolean {
  if (!existing) {
    return true
  }
  if (incoming.fromTurnSpend !== existing.fromTurnSpend) {
    return incoming.fromTurnSpend
  }
  if (incoming.fromTurnSpend && incoming.settled && !existing.settled) {
    return true
  }
  return incoming.capturedAt >= existing.capturedAt
}

function syncRetainedMeta(
  byTurn: Map<string, RetainedTurnUsage>,
  turnId: string,
  sequence: number | null,
  settled: boolean
): void {
  const existing = byTurn.get(turnId)
  if (!existing) {
    return
  }
  const nextSequence = sequence ?? existing.sequence
  const nextSettled = existing.settled || settled
  if (nextSequence !== existing.sequence || nextSettled !== existing.settled) {
    byTurn.set(turnId, { ...existing, sequence: nextSequence, settled: nextSettled })
  }
}

function upsertRetainedTurnUsage(
  byTurn: Map<string, RetainedTurnUsage>,
  turnId: string,
  incoming: RetainedTurnUsage
): void {
  const existing = byTurn.get(turnId)
  if (shouldReplaceTurnUsage(existing, incoming)) {
    byTurn.set(turnId, {
      ...incoming,
      sequence: incoming.sequence ?? existing?.sequence ?? null,
      settled: incoming.settled || (existing?.settled ?? false)
    })
  } else {
    syncRetainedMeta(byTurn, turnId, incoming.sequence, incoming.settled)
  }
}

function summarizeSpend(
  coverage: BaselineCoverage,
  byTurn: ReadonlyMap<string, RetainedTurnUsage>
): NativeChatSessionCumulativeUsage | null {
  const { baseline } = coverage
  let inputTokens = baseline?.inputTokens ?? 0
  let cacheCreationInputTokens = baseline?.cacheCreationInputTokens ?? 0
  let cacheReadInputTokens = baseline?.cacheReadInputTokens ?? 0
  let outputTokens = baseline?.outputTokens ?? 0
  let totalTokens = baseline?.totalTokens ?? 0
  let turnsCounted = baseline?.turnsCounted ?? 0

  for (const [turnId, entry] of byTurn) {
    if (isTurnCoveredByBaseline(turnId, entry, coverage)) {
      continue
    }
    const { usage } = entry
    inputTokens += usage.inputTokens
    cacheCreationInputTokens += usage.cacheCreationInputTokens
    cacheReadInputTokens += usage.cacheReadInputTokens
    outputTokens += usage.outputTokens
    totalTokens += contextTokensFromUsage(usage) + usage.outputTokens
    turnsCounted += 1
  }

  if (turnsCounted === 0 || totalTokens <= 0) {
    return null
  }

  return {
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    turnsCounted
  }
}

function mergeObservedTurnUsage(
  byTurn: Map<string, RetainedTurnUsage>,
  input: SessionCumulativeUsageInput,
  coverage: BaselineCoverage
): void {
  const { journalItems, latestTurn, turnId, liveContextUsage } = input
  const settledSequenceByTurn = new Map<string, number>()

  for (const item of journalItems) {
    if (isSubagentItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    const settled = turn.state !== 'running'
    if (settled) {
      settledSequenceByTurn.set(turn.turnId, item.sequence)
    }
    const parsed = readObservedTurnUsage(turn.contextUsage, turn.completedAt ?? turn.startedAt ?? 0)
    if (parsed) {
      upsertRetainedTurnUsage(byTurn, turn.turnId, { ...parsed, sequence: item.sequence, settled })
    } else {
      syncRetainedMeta(byTurn, turn.turnId, item.sequence, settled)
    }
  }

  if (latestTurn) {
    const settled = latestTurn.state !== 'running'
    const parsed = readObservedTurnUsage(
      latestTurn.contextUsage,
      latestTurn.completedAt ?? latestTurn.startedAt ?? 0
    )
    if (parsed) {
      upsertRetainedTurnUsage(byTurn, latestTurn.turnId, {
        ...parsed,
        sequence: settledSequenceByTurn.get(latestTurn.turnId) ?? null,
        settled
      })
    } else if (settled) {
      syncRetainedMeta(byTurn, latestTurn.turnId, null, true)
    }
  }

  // Once a settled whole-journal baseline is present, drop any retained anonymous `'__live__'`
  // fallback unconditionally (even when the current live reading is absent or report-only) so
  // the turn counted by the baseline is never double-counted under `'__live__'`.
  if (coverage.baseline !== null) {
    byTurn.delete('__live__')
  }

  const liveParsed = readObservedTurnUsage(liveContextUsage)
  if (liveParsed) {
    const activeTurnKey = turnId ?? latestTurn?.turnId ?? '__live__'
    if (activeTurnKey === '__live__') {
      if (coverage.baseline === null) {
        upsertRetainedTurnUsage(byTurn, '__live__', {
          ...liveParsed,
          sequence: null,
          settled: false
        })
      }
    } else {
      byTurn.delete('__live__')
      upsertRetainedTurnUsage(byTurn, activeTurnKey, {
        ...liveParsed,
        sequence: settledSequenceByTurn.get(activeTurnKey) ?? null,
        settled: settledSequenceByTurn.has(activeTurnKey)
      })
    }
  }
}

/**
 * Aggregates cumulative session token spend across the whole-journal baseline (when
 * available) plus loaded/live main-thread turns not already counted in it, deduplicated by turnId.
 */
export function computeSessionCumulativeUsage(
  input: SessionCumulativeUsageInput
): NativeChatSessionCumulativeUsage | null {
  const coverage = resolveBaselineCoverage(input.journalSpend)
  const byTurn = new Map<string, RetainedTurnUsage>()
  mergeObservedTurnUsage(byTurn, input, coverage)
  return summarizeSpend(coverage, byTurn)
}

/**
 * Session-scoped LRU store that retains observed per-turn spend (with spend-specific `capturedAt`
 * ordering so stale journal estimates never overwrite newer live readings) across transcript
 * trimming and context-report overwrites, while merging with the host's whole-journal SQL baseline.
 */
export class SessionCumulativeUsageStore {
  private readonly sessions = new Map<string, SessionUsageTrack>()

  private getOrCreate(sessionId: string, epoch: string | null): SessionUsageTrack {
    const existing = this.sessions.get(sessionId)
    if (existing) {
      this.sessions.delete(sessionId)
      if (existing.epoch !== epoch) {
        const reset: SessionUsageTrack = { epoch, byTurn: new Map(), lastBaseline: null }
        this.sessions.set(sessionId, reset)
        return reset
      }
      this.sessions.set(sessionId, existing)
      return existing
    }
    if (this.sessions.size >= MAX_CUMULATIVE_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined) {
        this.sessions.delete(oldest)
      }
    }
    const created: SessionUsageTrack = { epoch, byTurn: new Map(), lastBaseline: null }
    this.sessions.set(sessionId, created)
    return created
  }

  record(
    sessionId: string,
    input: SessionCumulativeUsageInput,
    epoch: string | null = null
  ): NativeChatSessionCumulativeUsage | null {
    if (!sessionId) {
      return null
    }
    const track = this.getOrCreate(sessionId, epoch)
    if (input.journalSpend !== undefined && input.journalSpend !== null) {
      track.lastBaseline = input.journalSpend
    }
    const coverage = resolveBaselineCoverage(input.journalSpend ?? track.lastBaseline)
    mergeObservedTurnUsage(track.byTurn, input, coverage)
    return summarizeSpend(coverage, track.byTurn)
  }
}

export function createSessionCumulativeUsageStore(): SessionCumulativeUsageStore {
  return new SessionCumulativeUsageStore()
}

export const sharedSessionCumulativeUsageStore = createSessionCumulativeUsageStore()

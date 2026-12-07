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
import { agentTurnVerdict } from '../agent-status/lifecycle/agent-turn-outcome'
import type { NativeChatSessionTpsSnapshot } from './native-chat-session-tps-extract'

export type TurnSample = {
  at: number
  exactTokens: number | null
  estimatedTokens: number
}

export const LIVE_TPS_WINDOW_MS = 6_000
const MIN_DURATION_MS = 250
const MIN_LIVE_WINDOW_MS = 300
const MIN_LIVE_DELTA_TOKENS = 1.5
const MAX_CUMULATIVE_SESSIONS = 200

export function validTpsDuration(
  ms: number | null | undefined,
  minMs = MIN_DURATION_MS
): number | null {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= minMs ? ms : null
}

export function computeTpsWindowRate(
  samples: readonly TurnSample[],
  nowMs: number,
  useExact: boolean
): { tps: number; tokens: number; durationMs: number } | null {
  if (samples.length < 2) {
    return null
  }
  const latest = samples.at(-1)
  if (!latest) {
    return null
  }
  const latestVal = useExact ? latest.exactTokens : latest.estimatedTokens
  if (latestVal === null || latestVal <= 0 || nowMs - latest.at > LIVE_TPS_WINDOW_MS) {
    return null
  }
  const cutoff = nowMs - LIVE_TPS_WINDOW_MS
  let anchor: TurnSample | null = null
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const candidate = samples[i]
    if (!candidate) {
      continue
    }
    const candidateVal = useExact ? candidate.exactTokens : candidate.estimatedTokens
    if (candidateVal === null) {
      continue
    }
    anchor = candidate
    if (candidate.at <= cutoff) {
      break
    }
  }
  const anchorVal = anchor ? (useExact ? anchor.exactTokens : anchor.estimatedTokens) : null
  if (!anchor || anchorVal === null) {
    return null
  }
  const deltaTokens = latestVal - anchorVal
  const deltaMs = Math.max(latest.at, nowMs) - anchor.at
  if (deltaMs < MIN_LIVE_WINDOW_MS || deltaTokens < MIN_LIVE_DELTA_TOKENS) {
    return null
  }
  return { tps: deltaTokens / (deltaMs / 1000), tokens: deltaTokens, durationMs: deltaMs }
}

export function formatSessionTpsValue(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) {
    return '0'
  }
  if (tps >= 1000) {
    return `${(tps / 1000).toFixed(1)}k`
  }
  if (tps >= 100) {
    return `${Math.round(tps)}`
  }
  return tps.toFixed(1)
}

export function formatSessionTpsLabel(snapshot: NativeChatSessionTpsSnapshot): string {
  const prefix = snapshot.source === 'estimated' ? '~' : ''
  return `${prefix}${formatSessionTpsValue(snapshot.tps)} tok/s`
}

export type NativeChatSessionRunState =
  | 'awaiting_input'
  | 'stopping'
  | 'working'
  | 'failed'
  | 'idle'

export type NativeChatSessionRunStateInput = {
  isWorking: boolean
  stopping?: boolean
  awaitingInput?: boolean
  hasReadError?: boolean
  latestTurn?: AgentJournalTurnLifecycle | null
}

/**
 * Maps existing structured-session signals onto a compact, deterministic run state
 * aligned with Orca's turn lifecycle and outcome verdicts.
 */
export function resolveNativeChatSessionRunState(
  input: NativeChatSessionRunStateInput
): NativeChatSessionRunState {
  if (input.awaitingInput) {
    return 'awaiting_input'
  }
  if (input.isWorking && input.stopping) {
    return 'stopping'
  }
  if (input.isWorking || input.latestTurn?.state === 'running') {
    return 'working'
  }
  if (input.hasReadError) {
    return 'failed'
  }
  if (input.latestTurn) {
    const verdict = agentTurnVerdict({
      state: input.latestTurn.state,
      outcome: input.latestTurn.outcome ?? null
    })
    if (verdict === 'failure') {
      return 'failed'
    }
  }
  return 'idle'
}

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
  const usedAt = usage?.used?.capturedAt ?? 0
  const windowAt = usage?.window?.capturedAt ?? 0
  const capturedAt = Math.max(usedAt, windowAt, fallbackAt)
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

function upsertRetainedTurnUsage(
  byTurn: Map<string, RetainedTurnUsage>,
  turnId: string,
  incoming: RetainedTurnUsage
): void {
  const existing = byTurn.get(turnId)
  if (shouldReplaceTurnUsage(existing, incoming)) {
    byTurn.set(turnId, {
      ...incoming,
      sequence: incoming.sequence ?? existing?.sequence ?? null
    })
  }
}

function summarizeSpend(
  baseline: AgentSessionCumulativeSpend | null,
  extraTurns: Iterable<RetainedTurnUsage>
): NativeChatSessionCumulativeUsage | null {
  let inputTokens = baseline?.inputTokens ?? 0
  let cacheCreationInputTokens = baseline?.cacheCreationInputTokens ?? 0
  let cacheReadInputTokens = baseline?.cacheReadInputTokens ?? 0
  let outputTokens = baseline?.outputTokens ?? 0
  let totalTokens = baseline?.totalTokens ?? 0
  let turnsCounted = baseline?.turnsCounted ?? 0

  for (const entry of extraTurns) {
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
  baselineSeq: number
): void {
  const { journalItems, latestTurn, turnId, liveContextUsage } = input
  const coveredByBaseline = new Set<string>()

  for (const item of journalItems) {
    if (isSubagentItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    const settled = turn.state !== 'running'
    if (settled && baselineSeq > 0 && item.sequence <= baselineSeq) {
      coveredByBaseline.add(turn.turnId)
      byTurn.delete(turn.turnId)
      continue
    }
    const parsed = readObservedTurnUsage(turn.contextUsage, turn.completedAt ?? turn.startedAt ?? 0)
    if (parsed) {
      upsertRetainedTurnUsage(byTurn, turn.turnId, {
        ...parsed,
        sequence: item.sequence,
        settled
      })
    }
  }

  if (latestTurn && !coveredByBaseline.has(latestTurn.turnId)) {
    const parsed = readObservedTurnUsage(
      latestTurn.contextUsage,
      latestTurn.completedAt ?? latestTurn.startedAt ?? 0
    )
    if (parsed) {
      upsertRetainedTurnUsage(byTurn, latestTurn.turnId, {
        ...parsed,
        sequence: null,
        settled: latestTurn.state !== 'running'
      })
    }
  }

  const liveParsed = readObservedTurnUsage(liveContextUsage)
  if (liveParsed) {
    const activeTurnKey = turnId ?? latestTurn?.turnId ?? '__live__'
    if (!coveredByBaseline.has(activeTurnKey)) {
      upsertRetainedTurnUsage(byTurn, activeTurnKey, {
        ...liveParsed,
        sequence: null,
        settled: false
      })
      if (activeTurnKey !== '__live__') {
        byTurn.delete('__live__')
      }
    }
  }
}

/**
 * Aggregates cumulative session token spend across the whole-journal baseline (when
 * available) plus loaded/live main-thread turns above it, deduplicated by turnId.
 */
export function computeSessionCumulativeUsage(
  input: SessionCumulativeUsageInput
): NativeChatSessionCumulativeUsage | null {
  const baseline = input.journalSpend?.settled ?? null
  const baselineSeq = input.journalSpend?.settledThroughSequence ?? 0
  const byTurn = new Map<string, RetainedTurnUsage>()
  mergeObservedTurnUsage(byTurn, input, baselineSeq)
  return summarizeSpend(baseline, byTurn.values())
}

/**
 * Session-scoped LRU store that retains observed per-turn spend (with `capturedAt` ordering
 * so stale journal estimates never overwrite newer live readings) across transcript trimming
 * and context-report overwrites, while merging with the host's whole-journal SQL baseline.
 */
export class SessionCumulativeUsageStore {
  private readonly sessions = new Map<string, SessionUsageTrack>()

  private getOrCreate(sessionId: string, epoch: string | null): SessionUsageTrack {
    const existing = this.sessions.get(sessionId)
    if (existing) {
      this.sessions.delete(sessionId)
      if (existing.epoch !== epoch) {
        const reset: SessionUsageTrack = { epoch, byTurn: new Map() }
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
    const created: SessionUsageTrack = { epoch, byTurn: new Map() }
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
    const baseline = input.journalSpend?.settled ?? null
    const baselineSeq = input.journalSpend?.settledThroughSequence ?? 0

    if (baselineSeq > 0) {
      for (const [key, entry] of track.byTurn) {
        if (entry.settled && entry.sequence !== null && entry.sequence <= baselineSeq) {
          track.byTurn.delete(key)
        }
      }
    }

    mergeObservedTurnUsage(track.byTurn, input, baselineSeq)
    return summarizeSpend(baseline, track.byTurn.values())
  }
}

export function createSessionCumulativeUsageStore(): SessionCumulativeUsageStore {
  return new SessionCumulativeUsageStore()
}

export const sharedSessionCumulativeUsageStore = createSessionCumulativeUsageStore()

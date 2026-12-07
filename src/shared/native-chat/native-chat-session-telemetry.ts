import {
  contextTokensFromUsage,
  type AgentSessionContextUsage,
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
  const deltaMs = latest.at - anchor.at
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

export type NativeChatSessionCumulativeUsage = {
  /** Sum of non-overlapping turn tokens: uncached input + cache write + cache read + output. */
  totalTokens: number
  /** Uncached input tokens across counted turns. */
  inputTokens: number
  /** Model output tokens across counted turns (never double-counts reasoning already included by providers). */
  outputTokens: number
  /** Cache read input tokens across counted turns. */
  cacheReadInputTokens: number
  /** Cache creation input tokens across counted turns. */
  cacheCreationInputTokens: number
  /** Number of main-thread turns with provider token breakdowns included in the total. */
  turnsCounted: number
}

export type SessionCumulativeUsageInput = {
  journalItems: readonly AgentJournalRenderItem[]
  latestTurn?: AgentJournalTurnLifecycle | null
  turnId?: string | null
  liveContextUsage?: AgentSessionContextUsage | null
}

function sanitizeCount(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Accepts only provider-reported per-turn token breakdowns (`kind: 'estimate'`) that carry
 * real turn billing/generation fields (`outputTokens > 0` or cache breakdown).
 * Context-window-only snapshots (`kind: 'report'`, `kind: 'percentage'`, or ACP `usage_update`
 * estimates with `outputTokens === 0` and zero cache fields) are excluded so single-turn window
 * sizes are never miscounted as cumulative spend.
 */
function readBillableTurnUsage(
  usage: AgentSessionContextUsage | null | undefined
): AgentSessionTokenUsage | null {
  const used = usage?.used
  if (!used || used.kind !== 'estimate') {
    return null
  }
  const inputTokens = sanitizeCount(used.usage.inputTokens)
  const cacheCreationInputTokens = sanitizeCount(used.usage.cacheCreationInputTokens)
  const cacheReadInputTokens = sanitizeCount(used.usage.cacheReadInputTokens)
  const outputTokens = sanitizeCount(used.usage.outputTokens)
  if (outputTokens === 0 && cacheCreationInputTokens === 0 && cacheReadInputTokens === 0) {
    return null
  }
  return {
    inputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    outputTokens
  }
}

function isSubagentItem(item: AgentJournalRenderItem): boolean {
  return Boolean(item.agentId || item.parentAgentId)
}

function summarizeTurnUsageMap(
  usageByTurn: ReadonlyMap<string, AgentSessionTokenUsage>
): NativeChatSessionCumulativeUsage | null {
  if (usageByTurn.size === 0) {
    return null
  }
  let inputTokens = 0
  let cacheCreationInputTokens = 0
  let cacheReadInputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  for (const usage of usageByTurn.values()) {
    inputTokens += usage.inputTokens
    cacheCreationInputTokens += usage.cacheCreationInputTokens
    cacheReadInputTokens += usage.cacheReadInputTokens
    outputTokens += usage.outputTokens
    totalTokens += contextTokensFromUsage(usage) + usage.outputTokens
  }
  if (totalTokens <= 0) {
    return null
  }
  return {
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    turnsCounted: usageByTurn.size
  }
}

function mergeObservedTurnUsage(
  usageByTurn: Map<string, AgentSessionTokenUsage>,
  input: SessionCumulativeUsageInput
): void {
  const { journalItems, latestTurn, turnId, liveContextUsage } = input
  for (const item of journalItems) {
    if (isSubagentItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    const parsed = readBillableTurnUsage(turn.contextUsage)
    if (parsed) {
      usageByTurn.set(turn.turnId, parsed)
    }
  }
  if (latestTurn) {
    const parsed = readBillableTurnUsage(latestTurn.contextUsage)
    if (parsed) {
      usageByTurn.set(latestTurn.turnId, parsed)
    }
  }
  const liveParsed = readBillableTurnUsage(liveContextUsage)
  if (liveParsed) {
    const activeTurnKey = turnId ?? latestTurn?.turnId ?? '__live__'
    usageByTurn.set(activeTurnKey, liveParsed)
  }
}

/**
 * Aggregates cumulative session token usage across all main-thread turns in the journal
 * (including history/restored turns), deduplicated by turnId so live updates replace rather
 * than double-count the active turn.
 */
export function computeSessionCumulativeUsage(
  input: SessionCumulativeUsageInput
): NativeChatSessionCumulativeUsage | null {
  const usageByTurn = new Map<string, AgentSessionTokenUsage>()
  mergeObservedTurnUsage(usageByTurn, input)
  return summarizeTurnUsageMap(usageByTurn)
}

/**
 * Session-scoped LRU store that retains observed per-turn usage across transcript window
 * trimming and subsequent context-report overwrites, strictly isolated by sessionId.
 */
export class SessionCumulativeUsageStore {
  private readonly sessions = new Map<string, Map<string, AgentSessionTokenUsage>>()

  private getOrCreate(sessionId: string): Map<string, AgentSessionTokenUsage> {
    const existing = this.sessions.get(sessionId)
    if (existing) {
      this.sessions.delete(sessionId)
      this.sessions.set(sessionId, existing)
      return existing
    }
    if (this.sessions.size >= MAX_CUMULATIVE_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined) {
        this.sessions.delete(oldest)
      }
    }
    const created = new Map<string, AgentSessionTokenUsage>()
    this.sessions.set(sessionId, created)
    return created
  }

  record(
    sessionId: string,
    input: SessionCumulativeUsageInput
  ): NativeChatSessionCumulativeUsage | null {
    if (!sessionId) {
      return null
    }
    const usageByTurn = this.getOrCreate(sessionId)
    mergeObservedTurnUsage(usageByTurn, input)
    return summarizeTurnUsageMap(usageByTurn)
  }
}

export function createSessionCumulativeUsageStore(): SessionCumulativeUsageStore {
  return new SessionCumulativeUsageStore()
}

export const sharedSessionCumulativeUsageStore = createSessionCumulativeUsageStore()

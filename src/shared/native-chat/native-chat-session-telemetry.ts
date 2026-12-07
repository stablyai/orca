import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import { agentTurnVerdict } from '../agent-status/lifecycle/agent-turn-outcome'
import type { NativeChatSessionTpsSnapshot } from './native-chat-session-tps-extract'

export {
  computeSessionCumulativeUsage,
  createSessionCumulativeUsageStore,
  SessionCumulativeUsageStore,
  sharedSessionCumulativeUsageStore,
  type NativeChatSessionCumulativeUsage,
  type SessionCumulativeUsageInput
} from './native-chat-session-usage'

export type TurnSample = {
  at: number
  exactTokens: number | null
  estimatedTokens: number
}

export const LIVE_TPS_WINDOW_MS = 6_000
const MIN_DURATION_MS = 250
const MIN_LIVE_WINDOW_MS = 300
const MIN_LIVE_DELTA_TOKENS = 1.5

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

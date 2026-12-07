import {
  LIVE_TPS_WINDOW_MS,
  computeTpsWindowRate,
  validTpsDuration,
  type TurnSample
} from './native-chat-session-telemetry'
import {
  extractTurnOutputStats,
  type ExtractedTurnOutputStats,
  type NativeChatSessionTpsSnapshot,
  type SessionTpsObservationInput
} from './native-chat-session-tps-extract'

export { formatSessionTpsLabel, formatSessionTpsValue } from './native-chat-session-telemetry'
export {
  estimateTokensFromText,
  extractTurnOutputStats,
  type ExtractedTurnOutputStats,
  type NativeChatSessionTpsSnapshot,
  type NativeChatSessionTpsSource,
  type SessionTpsObservationInput
} from './native-chat-session-tps-extract'

type TurnTrack = {
  turnKey: string
  firstOutputAt: number | null
  lastOutputAt: number | null
  lastExactTokens: number | null
  lastEstimatedTokens: number
  samples: TurnSample[]
  lastLiveSnapshot: NativeChatSessionTpsSnapshot | null
}

type SessionTrack = {
  sessionId: string
  turn: TurnTrack | null
  lastSnapshot: NativeChatSessionTpsSnapshot | null
}

const MIN_LIVE_WINDOW_MS = 300
const MIN_ESTIMATED_TOKENS = 2
const MIN_DISPLAY_TPS = 0.05
const MAX_SAMPLE_AGE_MS = 12_000
const MAX_SESSIONS = 200

function buildStreamingSnapshot(
  sessionId: string,
  turn: TurnTrack,
  stats: ExtractedTurnOutputStats,
  nowMs: number
): NativeChatSessionTpsSnapshot | null {
  const latestSample = turn.samples.at(-1)
  const outputStalled = latestSample !== undefined && nowMs - latestSample.at > LIVE_TPS_WINDOW_MS
  if (outputStalled) {
    return null
  }

  if (stats.exactOutputTokens !== null && stats.exactOutputTokens > 0) {
    const win = computeTpsWindowRate(turn.samples, nowMs, true)
    if (win) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: win.tps,
        source: 'exact',
        live: true,
        outputTokens: Math.round(win.tokens),
        durationMs: win.durationMs,
        updatedAt: nowMs
      }
    }
    const startRef = stats.startedAt ?? turn.firstOutputAt
    const elapsed = startRef !== null ? validTpsDuration(nowMs - startRef) : null
    if (elapsed !== null) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: stats.exactOutputTokens / (elapsed / 1000),
        source: 'exact',
        live: true,
        outputTokens: stats.exactOutputTokens,
        durationMs: elapsed,
        updatedAt: nowMs
      }
    }
    return null
  }

  if (stats.estimatedOutputTokens >= MIN_ESTIMATED_TOKENS) {
    const win = computeTpsWindowRate(turn.samples, nowMs, false)
    if (win) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: win.tps,
        source: 'estimated',
        live: true,
        outputTokens: Math.round(win.tokens),
        durationMs: win.durationMs,
        updatedAt: nowMs
      }
    }
    const startRef = turn.firstOutputAt ?? stats.startedAt
    const elapsed =
      startRef !== null ? validTpsDuration(nowMs - startRef, MIN_LIVE_WINDOW_MS) : null
    if (elapsed !== null) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: stats.estimatedOutputTokens / (elapsed / 1000),
        source: 'estimated',
        live: true,
        outputTokens: Math.round(stats.estimatedOutputTokens),
        durationMs: elapsed,
        updatedAt: nowMs
      }
    }
  }

  return turn.lastLiveSnapshot ? { ...turn.lastLiveSnapshot, live: true, updatedAt: nowMs } : null
}

function buildIdleSnapshot(
  sessionId: string,
  turn: TurnTrack,
  stats: ExtractedTurnOutputStats,
  nowMs: number
): NativeChatSessionTpsSnapshot | null {
  const observedSpan =
    turn.firstOutputAt !== null && turn.lastOutputAt !== null
      ? validTpsDuration(turn.lastOutputAt - turn.firstOutputAt)
      : null
  const journalSpan =
    stats.startedAt !== null && stats.completedAt !== null
      ? validTpsDuration(stats.completedAt - stats.startedAt)
      : null
  const providerDuration = validTpsDuration(stats.durationMs)

  if (stats.exactOutputTokens !== null && stats.exactOutputTokens > 0) {
    const dur = providerDuration ?? observedSpan ?? journalSpan
    if (dur !== null) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: stats.exactOutputTokens / (dur / 1000),
        source: 'exact',
        live: false,
        outputTokens: stats.exactOutputTokens,
        durationMs: dur,
        updatedAt: nowMs
      }
    }
    return null
  }

  if (stats.estimatedOutputTokens >= MIN_ESTIMATED_TOKENS) {
    const dur = observedSpan ?? providerDuration ?? journalSpan
    if (dur !== null) {
      return {
        sessionId,
        turnKey: stats.turnKey,
        tps: stats.estimatedOutputTokens / (dur / 1000),
        source: 'estimated',
        live: false,
        outputTokens: Math.round(stats.estimatedOutputTokens),
        durationMs: dur,
        updatedAt: nowMs
      }
    }
    if (turn.lastLiveSnapshot) {
      return { ...turn.lastLiveSnapshot, live: false, updatedAt: nowMs }
    }
  }

  return null
}

export class SessionTpsStore {
  private readonly sessions = new Map<string, SessionTrack>()

  private getOrCreate(sessionId: string): SessionTrack {
    const existing = this.sessions.get(sessionId)
    if (existing) {
      this.sessions.delete(sessionId)
      this.sessions.set(sessionId, existing)
      return existing
    }
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value
      if (oldestKey !== undefined) {
        this.sessions.delete(oldestKey)
      }
    }
    const created: SessionTrack = { sessionId, turn: null, lastSnapshot: null }
    this.sessions.set(sessionId, created)
    return created
  }

  record(
    sessionId: string,
    input: SessionTpsObservationInput,
    nowMs = Date.now()
  ): NativeChatSessionTpsSnapshot | null {
    if (!sessionId) {
      return null
    }
    const session = this.getOrCreate(sessionId)
    const stats = extractTurnOutputStats(input)
    if (!stats) {
      session.turn = null
      session.lastSnapshot = null
      return null
    }

    let turn = session.turn
    if (!turn || turn.turnKey !== stats.turnKey) {
      turn = {
        turnKey: stats.turnKey,
        firstOutputAt: null,
        lastOutputAt: null,
        lastExactTokens: null,
        lastEstimatedTokens: 0,
        samples: [],
        lastLiveSnapshot: null
      }
      session.turn = turn
    }

    const hasOutput =
      (stats.exactOutputTokens !== null && stats.exactOutputTokens > 0) || stats.outputChars > 0

    if (hasOutput) {
      const exactChanged =
        stats.exactOutputTokens !== null && stats.exactOutputTokens !== turn.lastExactTokens
      const estChanged = stats.estimatedOutputTokens > turn.lastEstimatedTokens + 0.01

      if (turn.firstOutputAt === null) {
        const historicalStart = stats.firstObservedAt ?? stats.startedAt
        turn.firstOutputAt =
          stats.isStreaming && historicalStart !== null && historicalStart < nowMs
            ? historicalStart
            : stats.isStreaming
              ? nowMs
              : historicalStart
      }
      if (exactChanged || estChanged) {
        if (stats.isStreaming) {
          turn.lastOutputAt = nowMs
        } else if (turn.lastOutputAt === null) {
          turn.lastOutputAt = stats.completedAt ?? stats.lastObservedAt
        }
        turn.lastExactTokens = stats.exactOutputTokens
        turn.lastEstimatedTokens = stats.estimatedOutputTokens
        if (stats.isStreaming) {
          turn.samples.push({
            at: nowMs,
            exactTokens: stats.exactOutputTokens,
            estimatedTokens: stats.estimatedOutputTokens
          })
          const pruneBefore = nowMs - MAX_SAMPLE_AGE_MS
          while (turn.samples.length > 2 && (turn.samples[1]?.at ?? nowMs) < pruneBefore) {
            turn.samples.shift()
          }
        }
      }
    }

    const rawSnapshot = stats.isStreaming
      ? buildStreamingSnapshot(sessionId, turn, stats, nowMs)
      : buildIdleSnapshot(sessionId, turn, stats, nowMs)
    const snapshot =
      rawSnapshot && Number.isFinite(rawSnapshot.tps) && rawSnapshot.tps >= MIN_DISPLAY_TPS
        ? rawSnapshot
        : null

    if (stats.isStreaming && snapshot) {
      turn.lastLiveSnapshot = snapshot
    }
    session.lastSnapshot = snapshot
    return snapshot
  }
}

export function createSessionTpsStore(): SessionTpsStore {
  return new SessionTpsStore()
}

export const sharedSessionTpsStore = createSessionTpsStore()

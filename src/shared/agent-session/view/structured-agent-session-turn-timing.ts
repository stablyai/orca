// Durable host-clock lifecycle endpoints/provider durations keep settled timing identical on desktop/mobile without client clocks.

import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isStructuredAgentSessionStopNote } from './structured-agent-session-stop-note-identity'
import { automaticSwitchMovedTurnItemIds } from '../../native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle,
  AgentJournalTurnLifecycleState
} from '../journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../lifecycle/records/agent-session-turn-record'
import {
  agentTurnVerdict,
  type AgentTurnOutcome
} from '../../agent-status/lifecycle/agent-turn-outcome'
import { structuredAgentTurnAnchors } from '../../native-chat/transcript/turns/native-chat-turn-membership'
import type {
  NativeChatSettledTurn,
  NativeChatSettledTurns
} from '../../native-chat/transcript/turns/native-chat-turn-status'
import type { AgentSessionLatestTurn } from '../agent-session-wire'

export type StructuredAgentTurnTiming = {
  tokenUsage?: AgentJournalTurnLifecycle['tokenUsage']
  state: AgentJournalTurnLifecycleState
  /** Host clock at provider turn-start receipt. */
  startedAt: number
  /** Opening send’s host clock; absent for resumed/history turns or older hosts. */
  requestedAt?: number
  /** Host clock at the terminal provider event; absent while running or unverifiable. */
  completedAt?: number
  /** The provider's own measurement; used when exact host endpoints are unavailable. */
  durationMs?: number
  /** Row append’s host clock; subtract start-to-append lag from the live anchor. */
  observedAt: number
  /** The turn's verdict, the provider's or the host-observed end's; absent when unknown. */
  verdict?: AgentTurnOutcome
}

function readTiming(
  { observedAt }: Pick<AgentJournalRenderItem, 'observedAt'>,
  turn: AgentJournalTurnLifecycle
): StructuredAgentTurnTiming | null {
  const { state, startedAt, requestedAt, completedAt, durationMs } = turn
  if (startedAt === undefined || !Number.isFinite(startedAt) || startedAt <= 0) {
    return null
  }
  const requested =
    requestedAt !== undefined && Number.isFinite(requestedAt) && requestedAt > 0
      ? requestedAt
      : undefined
  const end =
    completedAt !== undefined && Number.isFinite(completedAt) && completedAt >= startedAt
      ? completedAt
      : undefined
  const measured =
    durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0
      ? durationMs
      : undefined
  const verdict = agentTurnVerdict({ state, outcome: readAgentJournalTurnOutcome(turn) })
  return {
    state,
    startedAt,
    ...(requested !== undefined ? { requestedAt: requested } : {}),
    ...(end !== undefined ? { completedAt: end } : {}),
    ...(measured !== undefined ? { durationMs: measured } : {}),
    observedAt,
    ...(turn.tokenUsage ? { tokenUsage: turn.tokenUsage } : {}),
    ...(verdict ? { verdict } : {})
  }
}

/** One root-turn scan, indexed by provider ID and opener/self anchor (structuredAgentTurnAnchors).
 * Omit untimed anchor rows unless explicitly unverifiable (null). */
type StructuredAgentJournalTurns = {
  byAnchor: ReadonlyMap<string, StructuredAgentTurnTiming | null>
  byTurnId: ReadonlyMap<string, StructuredAgentTurnTiming | null>
  /** The newest turn's Stop was taken; a refusal rewrites its note as a failure. */
  stopTaken: boolean
}

function readStructuredAgentJournalTurns(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  latestTurn: AgentSessionLatestTurn | null | undefined
): StructuredAgentJournalTurns {
  const anchors = structuredAgentTurnAnchors(items, submissions, latestTurn)
  const byAnchor = new Map<string, StructuredAgentTurnTiming | null>()
  const byTurnId = new Map<string, StructuredAgentTurnTiming | null>()
  const movedTurns = automaticSwitchMovedTurnItemIds(items, submissions, anchors, latestTurn)
  const place = (
    { itemId }: { itemId: string },
    turn: AgentJournalTurnLifecycle,
    timing: StructuredAgentTurnTiming | null
  ): void => {
    const anchor = anchors.get(itemId)
    if (anchor === undefined) {
      return
    }
    if (timing?.verdict === 'failure' && movedTurns.has(itemId)) {
      byAnchor.set(anchor, null)
    } else if (timing || turn.state === 'unverifiable') {
      byAnchor.set(anchor, timing)
    }
  }
  // A finished turn's tail can be loaded without its record; the host's copy times it.
  for (const unloaded of [latestTurn?.unloadedPrevious, latestTurn]) {
    if (unloaded && unloaded.turn.state !== 'running') {
      place(unloaded, unloaded.turn, readTiming(unloaded, unloaded.turn))
    }
  }
  let stopTaken = false
  for (const item of items) {
    stopTaken ||=
      item.itemId.startsWith('orca:stop') &&
      item.body.kind === 'status' &&
      item.body.failure === undefined &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === latestTurn?.itemId &&
      isStructuredAgentSessionStopNote(item.itemId)
    const turn = anchors.has(item.itemId) ? readAgentJournalTurn(item.body) : null
    if (!turn) {
      continue
    }
    const timing = readTiming(item, turn)
    byTurnId.set(turn.turnId, timing)
    place(item, turn, timing)
  }
  return { byAnchor, byTurnId, stopTaken }
}

/** The turn's opening send still awaits the host's answer, so its clock has not started. */
export function structuredAgentTurnOpeningSendPending(
  turnKey: string | undefined,
  submissions: readonly AgentJournalSubmission[] = []
): boolean {
  return (
    turnKey !== undefined &&
    submissions.some(
      (submission) =>
        submission.dispatchState === 'pending' &&
        agentJournalSubmissionKey(submission.clientMessageId) === turnKey
    )
  )
}

/** Whole seconds a settled turn ran, or null when the host never observed its end. */
function completedStructuredAgentTurnSeconds(
  timing: StructuredAgentTurnTiming | null | undefined
): number | null {
  if (!timing || (timing.state !== 'completed' && timing.state !== 'interrupted')) {
    return null
  }
  // A host-sent turn uses the live clock's own interval, so "Worked for" matches what it counted.
  if (timing.requestedAt !== undefined && timing.completedAt !== undefined) {
    return Math.max(0, Math.floor((timing.completedAt - timing.startedAt) / 1000))
  }
  if (timing.durationMs !== undefined) {
    return Math.floor(timing.durationMs / 1000)
  }
  return timing.completedAt !== undefined
    ? Math.max(0, Math.floor((timing.completedAt - timing.startedAt) / 1000))
    : null
}

/** Convert elapsed host-only differences onto the client’s firstSeen clock to avoid skew. With hostNow, include pre-attach elapsed;
 * otherwise subtract only known start-to-append lag. Never subtract timestamps from different clocks. */
export function structuredAgentTurnLocalStartedAt(
  timing: StructuredAgentTurnTiming,
  firstSeenAt: number,
  hostNow?: number
): number {
  const hostElapsed =
    hostNow !== undefined && Number.isFinite(hostNow)
      ? hostNow - timing.startedAt
      : timing.observedAt - timing.startedAt
  // Clamp NTP-induced negative host elapsed so the counter cannot run backwards.
  return firstSeenAt - Math.max(0, hostElapsed)
}

function settledTurnsOf(
  turns: StructuredAgentJournalTurns,
  submissions: readonly AgentJournalSubmission[]
): NativeChatSettledTurns {
  const settled = new Map<string, NativeChatSettledTurn | null>()
  for (const [userItemId, timing] of turns.byAnchor) {
    const workedSeconds = completedStructuredAgentTurnSeconds(timing)
    settled.set(
      userItemId,
      workedSeconds === null || timing === null
        ? null
        : {
            startedAt: timing.startedAt,
            workedSeconds,
            ...(timing.tokenUsage ? { tokenUsage: timing.tokenUsage } : {}),
            ...(timing.verdict ? { verdict: timing.verdict } : {})
          }
    )
  }
  for (const submission of submissions) {
    const userItemId = agentJournalSubmissionKey(submission.clientMessageId)
    if (submission.dispatchState === 'rejected' && !settled.has(userItemId)) {
      settled.set(userItemId, null)
    }
  }
  return settled
}

/** Scan once for settled/running timings; nativeChatTurnMembership separately chooses the running bar. */
export function selectStructuredAgentTurnBars(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  turnId: string | null,
  /** The host's newest turn record, which times a turn whose row is not loaded. */
  latestTurn?: AgentSessionLatestTurn | null
): {
  settledTurns: NativeChatSettledTurns
  runningTiming: StructuredAgentTurnTiming | null
  /** A Stop of the running turn was taken, so it only has to end. */
  stopTaken: boolean
} {
  const turns = readStructuredAgentJournalTurns(items, submissions, latestTurn)
  const unloaded =
    turnId !== null && !turns.byTurnId.has(turnId) && latestTurn?.turn.turnId === turnId
      ? latestTurn
      : null
  return {
    settledTurns: settledTurnsOf(turns, submissions),
    stopTaken: turns.stopTaken && latestTurn?.turn.state === 'running',
    runningTiming: unloaded
      ? readTiming(unloaded, unloaded.turn)
      : turnId === null
        ? null
        : (turns.byTurnId.get(turnId) ?? null)
  }
}

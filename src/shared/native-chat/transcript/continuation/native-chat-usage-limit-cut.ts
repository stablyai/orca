// Derive usage-limit cuts from journal rows on each read for Continue; never store derived state.

import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { readAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import {
  refusedUsageLimitRefill,
  type AgentJournalCardSubmission
} from '../../../agent-session/requests/agent-session-queued-submission'
import type { AgentSessionUsageLimit } from '../../../agent-session/failures/agent-session-usage-limit'
import type { UsageLimitContinueIdentity } from '../../../agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { findInNativeChatTurn, latestNativeChatTurnSinceRequest } from './native-chat-orca-stop-cut'

/** What the agent is sent when a turn its usage limit ended is continued. It asks for the same
 *  models, or agents read the old limit line as one model's quota and switch models or stop. */
export const NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE =
  'Continue where you left off. Retry with the same models you were using, including for subagents.'

/** The limit a row reports, when it is a usage-limit row. */
export function nativeChatUsageLimitOfRow(
  item: AgentJournalRenderItem
): AgentSessionUsageLimit | null {
  if (!isRootAgentJournalItem(item) || item.body.kind !== 'status') {
    return null
  }
  const fact = readAgentSessionFailureFact(item.body.failure)
  return fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
}

export type NativeChatUsageLimitCut = AgentSessionUsageLimit & {
  turnItemId: string
  turnEndedAt?: number
}

/** How long after its reset a cut can still be continued automatically; older cuts stay manual. */
export const NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS = 24 * 60 * 60 * 1000

/** Whether Orca could ever continue this cut by itself: a known reset after its turn ended, at most a day ago. */
export function isNativeChatUsageLimitCutSchedulable(
  cut: NativeChatUsageLimitCut,
  now: number
): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } {
  return (
    cut.resetsAt !== undefined &&
    Number.isFinite(cut.resetsAt) &&
    cut.turnEndedAt !== undefined &&
    cut.resetsAt > cut.turnEndedAt &&
    now - cut.resetsAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  )
}

function readUsageCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf: Parameters<typeof latestNativeChatTurnSinceRequest>[2],
  latestTurn: AgentSessionLatestTurn | null | undefined,
  ignoreUnconfirmedPending: boolean,
  countCommandTurns = false
): NativeChatUsageLimitCut | null {
  let original: ReturnType<typeof refusedUsageLimitRefill>
  const latest = latestNativeChatTurnSinceRequest(items, submissions, bodyOf, undefined, {
    latestTurn,
    ignoreUnconfirmedPending,
    countCommandTurns,
    skipUser(id) {
      const send = submissions.findLast(
        (s) => s.dispatchState === 'rejected' && agentJournalSubmissionKey(s.clientMessageId) === id
      )
      const tag = send && refusedUsageLimitRefill(send)
      if (!tag) {
        return false
      }
      original ??= tag
      return tag.turnItemId === original.turnItemId && tag.resetsAt === original.resetsAt
    }
  })
  if (!latest || latest.verdict !== 'failure') {
    return null
  }
  const limit = findInNativeChatTurn(items, latest.turnItem.itemId, nativeChatUsageLimitOfRow)
  if (
    limit === null ||
    (original &&
      (original.turnItemId !== latest.turnItem.itemId || original.resetsAt !== limit.resetsAt))
  ) {
    return null
  }
  const turn = readAgentJournalTurn(latest.turnItem.body)
  return {
    turnItemId: latest.turnItem.itemId,
    ...limit,
    turnEndedAt: turn?.completedAt ?? latest.turnItem.recoveredAt
  }
}

/** The latest root turn, when a usage limit ended it and nothing was sent since. Null otherwise. */
export function latestNativeChatUsageLimitCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf?: Parameters<typeof latestNativeChatTurnSinceRequest>[2],
  latestTurn?: AgentSessionLatestTurn | null
): NativeChatUsageLimitCut | null {
  return readUsageCut(items, submissions, bodyOf, latestTurn, false)
}

/** Same usage-limit cut, retained across unconfirmed pending/held submissions until an accepted
 *  send or newer turn supersedes it in the journal. Used for keeping the dock card visible while
 *  disabling its actionable controls during ambiguous sends. */
export function latestUnresolvedNativeChatUsageLimitCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf?: Parameters<typeof latestNativeChatTurnSinceRequest>[2],
  latestTurn?: AgentSessionLatestTurn | null
): NativeChatUsageLimitCut | null {
  return readUsageCut(items, submissions, bodyOf, latestTurn, true)
}

/** The latest root turn, a conversation command's included, when nothing was sent since: its
 *  usage-limit notice is still current even when no cut takes it (a command, or a Stop's verdict). */
export function latestNativeChatTurnItemIdSinceSend(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn?: AgentSessionLatestTurn | null
): string | null {
  return (
    latestNativeChatTurnSinceRequest(items, submissions, undefined, undefined, {
      countCommandTurns: true,
      latestTurn
    })?.turnItem.itemId ??
    (submissions.some(refusedUsageLimitRefill)
      ? (readUsageCut(items, submissions, undefined, latestTurn, false, true)?.turnItemId ?? null)
      : null)
  )
}

/** The latest cut's automatic-continue identity, when its reset time is known. */
export function latestUsageLimitContinueIdentity(snapshot: {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalCardSubmission[]
}): UsageLimitContinueIdentity | undefined {
  return usageLimitContinueIdentity(
    latestNativeChatUsageLimitCut(snapshot.items, snapshot.submissions)
  )
}

/** What a Stop withdraws: the cut's automatic continue, or, with an unknown reset, the one an
 *  account switch can still give it. A cancel of a switched cut matches by turn, so its reset
 *  here is only a placeholder. */
export function usageLimitStopWithdrawal(
  cut: NativeChatUsageLimitCut | null
): UsageLimitContinueIdentity | undefined {
  return cut
    ? (usageLimitContinueIdentity(cut) ?? { turnItemId: cut.turnItemId, resetsAt: 0 })
    : undefined
}

/** A cut's automatic-continue identity, when its reset time is known. */
export function usageLimitContinueIdentity(
  cut: NativeChatUsageLimitCut | null
): UsageLimitContinueIdentity | undefined {
  return cut?.resetsAt !== undefined && Number.isFinite(cut.resetsAt)
    ? { turnItemId: cut.turnItemId, resetsAt: cut.resetsAt }
    : undefined
}

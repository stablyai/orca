// Derive usage-limit cuts from journal rows on each read for Continue; never store derived state.

import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { readAutomaticSwitchNote } from '../../../agent-session/journal/automatic-switch-note'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { readAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalCardSubmission } from '../../../agent-session/requests/agent-session-queued-submission'
import type { AgentSessionUsageLimit } from '../../../agent-session/failures/agent-session-usage-limit'
import { isStructuredAgentSessionWakeTurn } from '../../../agent-session/requests/structured-agent-session-wake-turn'
import type { UsageLimitContinueIdentity } from '../../../agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { findInNativeChatTurn, latestNativeChatTurnSinceRequest } from './native-chat-orca-stop-cut'

/** What the agent is sent when a turn its usage limit ended is continued. It asks for the same
 *  models, or agents read the old limit line as one model's quota and switch models or stop. */
export const NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE =
  'Continue where you left off. Retry with the same models you were using, including for subagents.'

const CONTINUE_AFTER_COMMANDS_STOPPED = `${NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE} Your background commands were stopped, so restart any you still need.`

export const nativeChatUsageLimitContinueMessage = (commandsStopped: boolean): string =>
  commandsStopped ? CONTINUE_AFTER_COMMANDS_STOPPED : NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE

/** Orca's own continue or a Continue button's: once accepted, only its words tell them from others. */
export const isNativeChatUsageLimitContinue = (
  body: AgentJournalItemBody,
  onlyAfterCommandStop = false
): boolean =>
  body.kind === 'message' &&
  body.role === 'user' &&
  body.blocks.length === 1 &&
  body.blocks[0].type === 'text' &&
  (body.blocks[0].text === CONTINUE_AFTER_COMMANDS_STOPPED ||
    (!onlyAfterCommandStop && body.blocks[0].text === NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE))

function automaticRetries(submissions: readonly AgentJournalSubmission[]) {
  const retries = new Map<string, string | null>()
  for (const input of submissions) {
    if (input.origin === 'client' || input.source || input.queuedMessageId) {
      continue
    }
    const root = input.usageLimitContinuation?.turnItemId
    if (root || input.origin === 'host') {
      retries.set(agentJournalSubmissionKey(input.clientMessageId), root ?? null)
      if (root && input.providerItemId && !retries.has(input.providerItemId)) {
        retries.set(input.providerItemId, root)
      }
    }
  }
  return retries
}

/** Onward notes name the original cut. Only its immediately preceding automatic retry moved too. */
export function automaticSwitchMovedTurnItemIds(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  anchors: ReadonlyMap<string, string>,
  latestTurn: AgentSessionLatestTurn | null | undefined
): ReadonlySet<string> {
  const moved = new Set<string>()
  let retries: ReturnType<typeof automaticRetries> | undefined
  let destinations: Map<string, string> | undefined
  let previousRoot: string | undefined
  let opener: AgentJournalRenderItem | undefined
  let turn: AgentJournalRenderItem | AgentSessionLatestTurn | undefined
  const previous = latestTurn?.unloadedPrevious
  for (const item of items) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const scope = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
    if (item.body.kind === 'message' && item.body.role === 'user') {
      if (!turn || scope !== turn.itemId) {
        opener = item
        turn = undefined
      }
    } else if (anchors.has(item.itemId)) {
      turn = item
    } else if (!turn && latestTurn && scope === latestTurn.itemId) {
      turn = latestTurn
    } else if (!turn && previous && scope === previous.itemId) {
      turn = previous
    }
    if (item.body.kind !== 'status') {
      continue
    }
    const note = readAutomaticSwitchNote(item.itemId, item.body.text)
    if (!note) {
      continue
    }
    if (note.move) {
      moved.add(note.turnItemId)
      if (scope) {
        destinations ??= new Map()
        destinations.set(scope, note.turnItemId)
      } else if (note.onward && turn) {
        retries ??= automaticRetries(submissions)
        const anchor = anchors.get(turn.itemId)
        const id =
          anchor === turn.itemId
            ? ('turn' in turn ? turn.turn : readAgentJournalTurn(turn.body))?.userItemId
            : anchor
        const root = id && retries.get(id)
        const hostRetry =
          root === null &&
          (!previousRoot || previousRoot === note.turnItemId) &&
          opener &&
          id === opener.itemId &&
          isNativeChatUsageLimitContinue(opener.body)
        if (root === note.turnItemId || hostRetry) {
          moved.add(turn.itemId)
        }
      }
    }
    previousRoot = note.turnItemId
    turn = undefined
  }
  if (destinations) {
    foldRefusedRetries(moved, destinations, anchors, retries ?? automaticRetries(submissions))
  }
  return moved
}

/** Back from each turn that worked, its note's scope, to the stopped turn the note names, which
 *  an older page may hold. */
function foldRefusedRetries(
  moved: Set<string>,
  destinations: ReadonlyMap<string, string>,
  anchors: ReadonlyMap<string, string>,
  retries: ReadonlyMap<string, string | null>
): void {
  let stopped: string | undefined
  for (const [id, openerId] of [...anchors].toReversed()) {
    if (destinations.has(id)) {
      stopped = destinations.get(id)
    } else if (id === stopped) {
      stopped = undefined
    } else if (stopped && retries.has(openerId)) {
      moved.add(id)
    }
  }
}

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

function usageLimitCutFromLatest(
  items: readonly AgentJournalRenderItem[],
  latest: ReturnType<typeof latestNativeChatTurnSinceRequest>
): NativeChatUsageLimitCut | null {
  if (!latest || latest.verdict !== 'failure') {
    return null
  }
  const limit = findInNativeChatTurn(items, latest.turnItem.itemId, nativeChatUsageLimitOfRow)
  if (limit === null) {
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
  return usageLimitCutFromLatest(
    items,
    latestNativeChatTurnSinceRequest(items, submissions, bodyOf, undefined, {
      latestTurn,
      usageLimitOfRow: nativeChatUsageLimitOfRow
    })
  )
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
  return usageLimitCutFromLatest(
    items,
    latestNativeChatTurnSinceRequest(items, submissions, bodyOf, undefined, {
      usageLimitOfRow: nativeChatUsageLimitOfRow,
      ignoreUnconfirmedPending: true,
      latestTurn
    })
  )
}

/** Rows a client reads back past a no-work wake turn to reach the turn a usage limit ended. */
const NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_ROWS = 1_000
/** Bounds the lookback's requests too, since byte-limited pages can be short. */
export const NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES = 5

/** A report can fill the loaded tail, leaving the limit or its owning turn on an older page. */
export function nativeChatUsageLimitCutNeedsOlderRows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn: AgentSessionLatestTurn | null | undefined
): boolean {
  if (
    !latestTurn ||
    !isStructuredAgentSessionWakeTurn(latestTurn.itemId, latestTurn.turn) ||
    items.length >= NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_ROWS
  ) {
    return false
  }
  let unloadedRequest = false
  let limitedTurnItemId: string | null = null
  const latest = latestNativeChatTurnSinceRequest(
    items,
    submissions,
    undefined,
    (item) => {
      if (item.turnScope?.kind === 'turn' && nativeChatUsageLimitOfRow(item)) {
        limitedTurnItemId ??= item.turnScope.turnItemId
      }
    },
    {
      usageLimitOfRow: nativeChatUsageLimitOfRow,
      ignoreUnconfirmedPending: true,
      onUnloadedRequest: () => {
        unloadedRequest = true
      }
    }
  )
  if (limitedTurnItemId === null) {
    return unloadedRequest && !!latestTurn.turn.originCallIds?.length
  }
  return latest === null && !items.some((item) => item.itemId === limitedTurnItemId)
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
      usageLimitOfRow: nativeChatUsageLimitOfRow,
      countCommandTurns: true,
      latestTurn
    })?.turnItem.itemId ?? null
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

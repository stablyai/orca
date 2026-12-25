// Which group operation a member's turn answers, read from who opened it.
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../agent-session/lifecycle/records/agent-session-turn-record'
import {
  isStructuredAgentSessionWakeNoticeRow,
  isStructuredAgentSessionWakeTurn
} from '../agent-session/requests/structured-agent-session-wake-turn'
import { structuredAgentSessionCommandTurn } from '../agent-session/view/structured-agent-session-command-turn-identity'
import { structuredAgentTurnAnchors } from '../native-chat/transcript/turns/native-chat-turn-membership'
import {
  botGroupSendOperation,
  rowsOfTurn,
  turnTakeovers,
  type BotGroupTakesOver,
  type GroupJournal
} from './bot-group-turn-takeovers'

function turnSubmission(
  snapshot: GroupJournal,
  turnItemId: string,
  anchors: ReadonlyMap<string, string>
): AgentJournalSubmission | undefined {
  const anchor = anchors.get(turnItemId)
  return snapshot.submissions.find(
    (submission) =>
      submission.answeredInTurn?.via !== 'steer' &&
      (submission.answeredInTurn?.turnItemId === turnItemId ||
        (anchor !== undefined &&
          (submission.providerItemId === anchor ||
            agentJournalSubmissionKey(submission.clientMessageId) === anchor)))
  )
}

/** The group operation whose message opened this turn, if one did; with `takesOver`, the newest
 *  person post steered into it, whose reply the turn's end is, also in a turn no message opened. */
export function botGroupTurnOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  ),
  takesOver?: BotGroupTakesOver
): string | null {
  const opener = turnSubmission(snapshot, turnItemId, anchors)
  const opened = opener ? botGroupSendOperation(opener) : null
  if (!takesOver) {
    return opened
  }
  const takeovers = turnTakeovers(
    snapshot,
    turnItemId,
    rowsOfTurn(snapshot, turnItemId),
    opener,
    takesOver
  )
  return takeovers.at(-1)?.operationId ?? opened
}

/** Whether a turn's record names one of Orca's sends as its opener: a turn no loaded send opened
 *  was then opened by one this read lacks. One naming itself, or none (an older host's), names none. */
export function botGroupTurnNamesSend(record: AgentJournalRenderItem | undefined): boolean {
  const opener = record?.body.kind === 'turn' ? record.body.userItemId : undefined
  return (
    opener !== undefined &&
    opener !== record?.itemId &&
    parseAgentJournalItemKey(opener)?.provider === 'orca'
  )
}

/** A woken turn that succeeded on Orca's notices alone: no answer of its own to carry on. */
export function botGroupWakeDidNoWork(
  record: AgentJournalRenderItem | undefined,
  rows: readonly AgentJournalRenderItem[]
): boolean {
  return (
    record !== undefined &&
    isStructuredAgentSessionWakeTurn(record.itemId, readAgentJournalTurn(record.body)) &&
    rows.every((row) => row.itemId === record.itemId || isStructuredAgentSessionWakeNoticeRow(row))
  )
}

/** The turn the member opened on its own whose answer Orca's continue carries on in this one, by
 *  `indexAnsweredTurns`'s rule: its reply belongs to that woken turn's room line, not to the post
 *  before it. Null where a person's post steered into the woken turn, whose reply it then is. */
export function botGroupCarriedOnWokenTurn(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  )
): string | null {
  const continues = (send: AgentJournalSubmission | undefined, id: string) =>
    send !== undefined && botGroupOrcaContinue(send) && !isCommandTurn(send, id)
  if (!continues(turnSubmission(snapshot, turnItemId, anchors), turnItemId)) {
    return null
  }
  const turns = [...anchors.keys()]
  for (let at = turns.lastIndexOf(turnItemId) - 1; at >= 0; at--) {
    const opener = turnSubmission(snapshot, turns[at], anchors)
    if (opener) {
      if (continues(opener, turns[at]) || isCommandTurn(opener, turns[at])) {
        continue
      }
      return null
    }
    if (botGroupTurnOperation(snapshot, turns[at], anchors, takesOver)) {
      return null
    }
    const record = snapshot.items.find(({ itemId }) => itemId === turns[at])
    if (
      !botGroupTurnNamesSend(record) &&
      !botGroupWakeDidNoWork(record, rowsOfTurn(snapshot, turns[at]))
    ) {
      return turns[at]
    }
  }
  return null
}

/** The operation this turn answers: its opener's, or the one whose cut answer Orca carries on in
 *  it; none where that answer is a woken turn's own (`botGroupCarriedOnWokenTurn`). */
export function botGroupAnsweredOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const opener = turnSubmission(snapshot, turnItemId, anchors)
  if (!opener || !botGroupOrcaContinue(opener) || isCommandTurn(opener, turnItemId)) {
    return botGroupTurnOperation(snapshot, turnItemId, anchors, takesOver)
  }
  return botGroupCarriedOnWokenTurn(snapshot, turnItemId, takesOver, anchors)
    ? null
    : botGroupLatestOperation(snapshot, turnItemId, takesOver, anchors)
}

/** The turn whose operation each turn answers, by `botGroupAnsweredOperation`'s rule, in one pass.
 *  `takenOver`: whether a person's post steered into the turn takes its reply. `woken`: whether the
 *  member opened the turn on its own, so what Orca carries on after it answers no post. */
export function indexAnsweredTurns(
  anchors: ReadonlyMap<string, string>,
  openers: ReadonlyMap<string, AgentJournalSubmission>,
  takenOver: (turnItemId: string) => boolean,
  woken: (turnItemId: string) => boolean
): ReadonlyMap<string, string> {
  const answeredTurns = new Map<string, string>()
  let answered: string | undefined
  for (const turnId of anchors.keys()) {
    const opener = openers.get(turnId)
    if (!opener) {
      if (takenOver(turnId)) {
        answered = turnId
        answeredTurns.set(turnId, turnId)
      } else if (woken(turnId)) {
        answered = undefined
      }
      continue
    }
    const command = isCommandTurn(opener, turnId)
    if (!command && !botGroupOrcaContinue(opener)) {
      answered = turnId
    }
    const turn = command ? turnId : answered
    if (turn) {
      answeredTurns.set(turnId, turn)
    }
  }
  return answeredTurns
}

/** With `takesOver`: the posts this turn answered before its newest person post took it over. */
export function botGroupTurnContinued(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver: BotGroupTakesOver
): string[] {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const opener = turnSubmission(snapshot, turnItemId, anchors)
  const takeovers = turnTakeovers(
    snapshot,
    turnItemId,
    rowsOfTurn(snapshot, turnItemId),
    opener,
    takesOver
  )
  const before = takeovers.slice(0, -1).map((taken) => taken.operationId)
  return takeovers.length ? [...(opener ? [botGroupSendOperation(opener)] : []), ...before] : []
}

/** Any host send naming no sender and not a queued card: in a group seat, Orca's own continue of
 *  the work before it (after a usage limit or a restart, an idle compaction). Room posts name the
 *  person or omit origin, and mail names its sender. */
export const botGroupOrcaContinue = (
  submission: Pick<AgentJournalSubmission, 'origin' | 'source' | 'queuedMessageId'>
): boolean =>
  submission.origin === 'host' &&
  submission.source === undefined &&
  submission.queuedMessageId === undefined

const isCommandTurn = (send: AgentJournalSubmission, turnItemId: string): boolean =>
  structuredAgentSessionCommandTurn(send.clientMessageId).itemId === turnItemId

/** The group operation of the newest turn through this one that a message opened: a turn the agent
 *  opened on its own, as a background task's end wakes it, or Orca's continue opened, continues
 *  the one before it, past any compaction. With `takesOver`, an earlier turn the agent opened
 *  answers the newest person post steered into it, unless `wokenSteers` is false; this turn itself
 *  still continues the one before. */
export function botGroupLatestOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  ),
  wokenSteers = true
): string | null {
  const turns = [...anchors.keys()]
  const from = turns.lastIndexOf(turnItemId)
  for (let at = from; at >= 0; at--) {
    const submission = turnSubmission(snapshot, turns[at], anchors)
    if (wokenSteers && !submission && at < from) {
      const taken = botGroupTurnOperation(snapshot, turns[at], anchors, takesOver)
      if (taken) {
        return taken
      }
    }
    if (submission && !botGroupOrcaContinue(submission) && !isCommandTurn(submission, turns[at])) {
      return takesOver
        ? botGroupTurnOperation(snapshot, turns[at], anchors, takesOver)
        : botGroupSendOperation(submission)
    }
  }
  return null
}

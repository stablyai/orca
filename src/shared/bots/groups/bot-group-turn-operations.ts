// Which group operation a member's turn answers, read from who opened it.
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionCommandTurn } from '../../agent-session/view/structured-agent-session-command-turn-identity'
import { structuredAgentTurnAnchors } from '../../native-chat/transcript/turns/native-chat-turn-membership'
import {
  botGroupSendOperation,
  indexTurnTakeovers,
  rowsOfTurn,
  turnTakeovers,
  type BotGroupTakesOver,
  type GroupJournal
} from './bot-group-turn-takeovers'

/** The send that opened this turn, if one did. */
export function turnSubmission(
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
 *  person post steered into it, whose reply the turn's end is. */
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
  if (!opener) {
    return null
  }
  if (!takesOver) {
    return botGroupSendOperation(opener)
  }
  const takeovers = turnTakeovers(
    snapshot,
    turnItemId,
    rowsOfTurn(snapshot, turnItemId),
    opener,
    takesOver
  )
  return takeovers.at(-1)?.operationId ?? botGroupSendOperation(opener)
}

/** The row of the turn this group operation's message opened, by `botGroupTurnOperation`'s rule, in one pass. */
export function botGroupTurnOpenedBy(
  snapshot: GroupJournal,
  operationId: string
): AgentJournalRenderItem | undefined {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const { openers } = indexTurnTakeovers(snapshot, anchors, undefined, true)
  return snapshot.items.find((item) => {
    const opener = item.body.kind === 'turn' ? openers.get(item.itemId) : undefined
    return opener !== undefined && botGroupSendOperation(opener) === operationId
  })
}

/** Whether the agent opened this turn: one a send opened names that send, loaded here or not. */
export function botGroupOwnTurn(record: AgentJournalRenderItem | undefined): boolean {
  return (
    record?.body.kind === 'turn' &&
    parseAgentJournalItemKey(record.body.userItemId ?? '')?.provider !== 'orca'
  )
}

/** The turn the agent opened with no message asking for it, when this is that turn or Orca carries it on. */
export function ownTurnOpener(snapshot: GroupJournal, turnItemId: string): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const turns = [...anchors.keys()]
  for (let at = turns.lastIndexOf(turnItemId); at >= 0; at--) {
    const opener = turnSubmission(snapshot, turns[at], anchors)
    if (!opener) {
      const record = snapshot.items.find(({ itemId }) => itemId === turns[at])
      return record && botGroupOwnTurn(record) ? record.itemId : null
    }
    const command = isCommandTurn(opener, turns[at])
    if (command ? turns[at] === turnItemId : !botGroupOrcaContinue(opener)) {
      return null
    }
  }
  return null
}

/** The operation this turn answers: its opener's, or the one whose cut answer Orca carries on in it. */
export function botGroupAnsweredOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const opener = turnSubmission(snapshot, turnItemId, anchors)
  return opener && botGroupOrcaContinue(opener) && !isCommandTurn(opener, turnItemId)
    ? ownTurnOpener(snapshot, turnItemId)
      ? null
      : botGroupLatestOperation(snapshot, turnItemId, takesOver, anchors)
    : botGroupTurnOperation(snapshot, turnItemId, anchors, takesOver)
}

/** The turn whose operation each turn answers, by `botGroupAnsweredOperation`'s rule, in one pass. */
export function indexAnsweredTurns(
  anchors: ReadonlyMap<string, string>,
  openers: ReadonlyMap<string, AgentJournalSubmission>,
  items: ReadonlyMap<string, AgentJournalRenderItem>
): ReadonlyMap<string, string> {
  const answeredTurns = new Map<string, string>()
  let answered: string | undefined
  for (const turnId of anchors.keys()) {
    const opener = openers.get(turnId)
    if (!opener) {
      // A continue after a turn the agent opened carries on no post's answer.
      answered = botGroupOwnTurn(items.get(turnId)) ? undefined : answered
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
  return opener && takeovers.length
    ? [botGroupSendOperation(opener), ...takeovers.slice(0, -1).map((taken) => taken.operationId)]
    : []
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

export const isCommandTurn = (send: AgentJournalSubmission, turnItemId: string): boolean =>
  structuredAgentSessionCommandTurn(send.clientMessageId).itemId === turnItemId

/** The group operation of the newest turn through this one that a message opened: a turn the agent
 *  opened on its own, as a background task's end wakes it, or Orca's continue opened, continues
 *  the one before it, past any compaction. */
export function botGroupLatestOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  )
): string | null {
  const turns = [...anchors.keys()]
  for (let at = turns.lastIndexOf(turnItemId); at >= 0; at--) {
    const submission = turnSubmission(snapshot, turns[at], anchors)
    if (submission && !botGroupOrcaContinue(submission) && !isCommandTurn(submission, turns[at])) {
      return takesOver
        ? botGroupTurnOperation(snapshot, turns[at], anchors, takesOver)
        : botGroupSendOperation(submission)
    }
  }
  return null
}

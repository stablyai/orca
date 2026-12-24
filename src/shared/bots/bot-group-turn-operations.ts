// Which group operation a member's turn answers, read from who opened it.
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../agent-session/journal/agent-session-journal-types'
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

/** The operation this turn answers: its opener's, or the one whose cut answer Orca carries on in it. */
export function botGroupAnsweredOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const opener = turnSubmission(snapshot, turnItemId, anchors)
  return opener && botGroupOrcaContinue(opener) && !isCommandTurn(opener, turnItemId)
    ? botGroupLatestOperation(snapshot, turnItemId, takesOver, anchors)
    : botGroupTurnOperation(snapshot, turnItemId, anchors, takesOver)
}

/** The turn whose operation each turn answers, by `botGroupAnsweredOperation`'s rule, in one pass.
 *  `takenOver`: whether a person's post steered into the turn takes its reply. */
export function indexAnsweredTurns(
  anchors: ReadonlyMap<string, string>,
  openers: ReadonlyMap<string, AgentJournalSubmission>,
  takenOver: (turnItemId: string) => boolean
): ReadonlyMap<string, string> {
  const answeredTurns = new Map<string, string>()
  let answered: string | undefined
  for (const turnId of anchors.keys()) {
    const opener = openers.get(turnId)
    if (!opener) {
      if (takenOver(turnId)) {
        answered = turnId
        answeredTurns.set(turnId, turnId)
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
 *  answers the newest person post steered into it; this turn itself still continues the one
 *  before. */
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
  const from = turns.lastIndexOf(turnItemId)
  for (let at = from; at >= 0; at--) {
    const submission = turnSubmission(snapshot, turns[at], anchors)
    if (!submission && at < from) {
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

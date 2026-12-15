import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage } from './bot-group-schema'

type GroupJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

/** The group operation a send carries: its queued card's id, else its own client id. */
export const botGroupSendOperation = (
  submission: Pick<AgentJournalSubmission, 'queuedMessageId' | 'clientMessageId'>
): string => submission.queuedMessageId ?? submission.clientMessageId

/** A person's own words in the room: not an automation's run, an item change or a worker report. */
export function isBotGroupPersonPost(
  message: Pick<
    BotGroupMessage,
    'author' | 'automationRun' | 'memorySource' | 'fromItems' | 'fromReports' | 'mailFollowUp'
  >
): boolean {
  return (
    message.author.kind === 'owner' &&
    message.automationRun === undefined &&
    message.memorySource === undefined &&
    message.fromItems !== true &&
    message.fromReports !== true &&
    message.mailFollowUp !== true
  )
}

/** Whether a room operation is a person's own post, whose steer into a turn a person's post opened
 *  takes that turn's reply from there on. Absent: no operation does, and steers keep the opener's. */
export type BotGroupTakesOver = (operationId: string) => boolean

/** The takeover rule over a set of person post operations; none without one. */
export const botGroupTakesOverOf = (
  persons: ReadonlySet<string> | undefined
): BotGroupTakesOver | undefined => (persons ? (id) => persons.has(id) : undefined)

type TurnTakeover = { operationId: string; at: number }

/** The person posts steered into this turn, in row order, when a person's post opened it. Each
 *  answers from its own row on; the opener keeps the rows before the first. */
export function turnTakeovers(
  snapshot: GroupJournal,
  turnItemId: string,
  rows: readonly AgentJournalRenderItem[],
  opener: string | null,
  takesOver: BotGroupTakesOver | undefined
): TurnTakeover[] {
  if (!takesOver || opener === null || !takesOver(opener)) {
    return []
  }
  const takeovers: TurnTakeover[] = []
  for (const submission of snapshot.submissions) {
    const operationId = botGroupSendOperation(submission)
    if (
      submission.dispatchState !== 'accepted' ||
      submission.answeredInTurn?.via !== 'steer' ||
      submission.answeredInTurn.turnItemId !== turnItemId ||
      !takesOver(operationId)
    ) {
      continue
    }
    const promptKey = agentJournalSubmissionKey(submission.clientMessageId)
    const at = rows.findIndex(
      (row) =>
        row.itemId === promptKey ||
        (submission.providerItemId !== null && row.itemId === submission.providerItemId)
    )
    if (at !== -1 && !takeovers.some((taken) => taken.operationId === operationId)) {
      takeovers.push({ operationId, at })
    }
  }
  return takeovers.sort((a, b) => a.at - b.at)
}

/** The turn's rows one operation answers: its turn row, plus its stretch between takeovers. */
export function takeoverStretch(
  rows: readonly AgentJournalRenderItem[],
  turnItemId: string,
  takeovers: readonly TurnTakeover[],
  operationId: string | null
): AgentJournalRenderItem[] {
  const index = takeovers.findIndex((taken) => taken.operationId === operationId)
  const from = index === -1 ? 0 : takeovers[index].at
  const to = takeovers[index + 1]?.at ?? rows.length
  return rows.filter((row, at) => row.itemId === turnItemId || (at >= from && at < to))
}

export function rowsOfTurn(snapshot: GroupJournal, turnItemId: string): AgentJournalRenderItem[] {
  return snapshot.items.filter(
    (item) =>
      item.itemId === turnItemId ||
      (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turnItemId)
  )
}

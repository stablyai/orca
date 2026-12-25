import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage } from './bot-group-schema'

export type GroupJournal = {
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

/** Whether a room operation is a person's own post, whose steer into a turn a person's post opened,
 *  or one no message opened, takes that turn's reply from there on. Absent: no operation does, and
 *  steers keep the opener's. */
export type BotGroupTakesOver = (operationId: string, role?: 'opener' | 'steer') => boolean

/** The takeover rule over a set of person post operations; none without one. */
export const botGroupTakesOverOf = (
  persons: ReadonlySet<string> | undefined
): BotGroupTakesOver | undefined => (persons ? (id) => persons.has(id) : undefined)

export type BotGroupTurnStretch = {
  items: AgentJournalRenderItem[]
  continuedBy?: string
  /** Steered into a turn its opener keeps: only that turn's row, for whether it still works. */
  openerKeepsTurn?: true
  /** Another post on this page already shows the running turn. */
  workingElsewhere?: true
  /** Orca is carrying on an answer that had ended, so its saved end no longer holds. */
  carryingOn?: true
}

type TurnTakeover = { operationId: string; at: number }

/** The person posts steered into this turn, in row order, when a person's post opened it or no
 *  message did (the member woke on its own). Each answers from its own row on; the opener, if any,
 *  keeps the rows before the first. */
export function turnTakeovers(
  snapshot: Pick<GroupJournal, 'submissions'>,
  turnItemId: string,
  rows: readonly AgentJournalRenderItem[],
  opener: AgentJournalSubmission | undefined,
  takesOver: BotGroupTakesOver | undefined
): TurnTakeover[] {
  if (!takesOver || (opener && !takesOver(botGroupSendOperation(opener), 'opener'))) {
    return []
  }
  const takeovers: TurnTakeover[] = []
  const seen = new Set<string>()
  let positions: Map<string, number> | undefined
  for (const submission of snapshot.submissions) {
    const operationId = botGroupSendOperation(submission)
    if (
      submission.dispatchState !== 'accepted' ||
      submission.answeredInTurn?.via !== 'steer' ||
      submission.answeredInTurn.turnItemId !== turnItemId ||
      !takesOver(operationId, 'steer')
    ) {
      continue
    }
    const promptKey = agentJournalSubmissionKey(submission.clientMessageId)
    positions ??= new Map(rows.map((row, index) => [row.itemId, index]))
    // Codex may reuse the opener's provider id for a steer.
    const at =
      positions.get(promptKey) ??
      (submission.providerItemId &&
      submission.providerItemId !== opener?.providerItemId &&
      (!opener || submission.providerItemId !== agentJournalSubmissionKey(opener.clientMessageId))
        ? positions.get(submission.providerItemId)
        : undefined)
    if (at !== undefined && !seen.has(operationId)) {
      seen.add(operationId)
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
): BotGroupTurnStretch {
  const index = takeovers.findIndex((taken) => taken.operationId === operationId)
  const from = index === -1 ? 0 : takeovers[index].at
  const next = takeovers[index + 1]
  const to = next?.at ?? rows.length
  return {
    items: rows.filter((row, at) => row.itemId === turnItemId || (at >= from && at < to)),
    ...(next ? { continuedBy: next.operationId } : {})
  }
}

function keepBeforeContinuation({ body }: AgentJournalRenderItem): boolean {
  return body.kind !== 'turn' && !(body.kind === 'status' && body.failure)
}

/** A cut answer carried on in Orca's own later turn. Only the final turn keeps its end or failure. */
export function carriedOnStretch(
  cut: BotGroupTurnStretch,
  rows: readonly AgentJournalRenderItem[],
  earlier: readonly (readonly AgentJournalRenderItem[])[] = []
): BotGroupTurnStretch {
  const turn = rows.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn') {
    return cut
  }
  const items = cut.items.filter(keepBeforeContinuation)
  for (const prior of earlier) {
    for (const row of prior) {
      if (keepBeforeContinuation(row)) {
        items.push(row)
      }
    }
  }
  for (const row of rows) {
    items.push(row)
  }
  return { items, ...(turn.body.state === 'running' ? { carryingOn: true as const } : {}) }
}

export function joinContinuedTurns(
  cut: BotGroupTurnStretch,
  chunks: readonly (readonly AgentJournalRenderItem[])[],
  hasTurn: (rows: readonly AgentJournalRenderItem[]) => boolean
): BotGroupTurnStretch {
  if (chunks.length === 1) {
    return carriedOnStretch(cut, chunks[0])
  }
  const turns = chunks.filter(hasTurn)
  const last = turns.pop()
  return last ? carriedOnStretch(cut, last, turns) : cut
}

export function rowsOfTurn(snapshot: GroupJournal, turnItemId: string): AgentJournalRenderItem[] {
  return snapshot.items.filter(
    (item) =>
      item.itemId === turnItemId ||
      (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turnItemId)
  )
}

/** Index only turns that accepted steers, or every turn. Match the first non-steer by turn or anchor in journal order. */
export function indexTurnTakeovers(
  snapshot: GroupJournal,
  anchors: ReadonlyMap<string, string>,
  takesOver: BotGroupTakesOver | undefined,
  everyTurn: boolean
) {
  const steers = new Map<string, AgentJournalSubmission[]>()
  if (takesOver) {
    for (const submission of snapshot.submissions) {
      const answer = submission.answeredInTurn
      if (answer?.via === 'steer' && submission.dispatchState === 'accepted') {
        const sends = steers.get(answer.turnItemId) ?? []
        sends.push(submission)
        steers.set(answer.turnItemId, sends)
      }
    }
  }
  const openers = new Map<string, AgentJournalSubmission>()
  if (steers.size || everyTurn) {
    const byAnchor = new Map<string, string[]>()
    for (const id of (everyTurn ? anchors : steers).keys()) {
      const anchor = anchors.get(id)
      if (anchor) {
        const ids = byAnchor.get(anchor) ?? []
        ids.push(id)
        byAnchor.set(anchor, ids)
      }
    }
    for (const send of snapshot.submissions) {
      if (send.answeredInTurn?.via === 'steer') {
        continue
      }
      const ids = [
        send.answeredInTurn?.turnItemId,
        ...(byAnchor.get(agentJournalSubmissionKey(send.clientMessageId)) ?? []),
        ...(send.providerItemId ? (byAnchor.get(send.providerItemId) ?? []) : [])
      ]
      for (const id of ids) {
        if (id && (everyTurn || steers.has(id)) && !openers.has(id)) {
          openers.set(id, send)
        }
      }
    }
  }
  const partitions = new Map<string, TurnTakeover[]>()
  const takeoversOf = (turnId: string, rows: readonly AgentJournalRenderItem[]) => {
    const sends = steers.get(turnId)
    if (!sends) {
      return []
    }
    let result = partitions.get(turnId)
    if (!result) {
      result = turnTakeovers({ submissions: sends }, turnId, rows, openers.get(turnId), takesOver)
      partitions.set(turnId, result)
    }
    return result
  }
  return { openers, steers, takeoversOf }
}

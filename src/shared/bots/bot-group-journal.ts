import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { structuredAgentTurnAnchors } from '../native-chat/transcript/turns/native-chat-turn-membership'

type GroupJournal = Pick<AgentJournalSnapshot, 'submissions'> & {
  items: readonly AgentJournalRenderItem[]
}

type WorkerRead = {
  ids: readonly string[]
  attached: readonly AgentJournalRenderItem[]
  rows: AgentJournalRenderItem[]
}

type WorkerReadsByTurn = WeakMap<AgentJournalRenderItem[], Map<string, WorkerRead>>

const submissionsByOperation = new WeakMap<
  GroupJournal['submissions'],
  ReadonlyMap<string, AgentJournalSubmission>
>()
const noItems: AgentJournalRenderItem[] = []
const noWorkers: readonly string[] = []

function submissionOf({ submissions }: GroupJournal, operationId: string) {
  let byOperation = submissionsByOperation.get(submissions)
  if (!byOperation) {
    const indexed = new Map<string, AgentJournalSubmission>()
    // Later attempts win for both ids, including a queued message that was sent again.
    for (const submission of submissions) {
      indexed.set(submission.clientMessageId, submission)
      if (submission.queuedMessageId !== undefined) {
        indexed.set(submission.queuedMessageId, submission)
      }
    }
    byOperation = indexed
    submissionsByOperation.set(submissions, byOperation)
  }
  return byOperation.get(operationId)
}

function sameRows<T>(previous: readonly T[], next: readonly T[]): boolean {
  return previous.length === next.length && next.every((row, index) => row === previous[index])
}

function buildBotGroupJournal(
  snapshot: GroupJournal,
  turnAnchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions),
  previousTurns?: ReadonlyMap<string, AgentJournalRenderItem[]>,
  retainedWorkerReads?: WorkerReadsByTurn
) {
  const openedBy = new Map([...turnAnchors].map(([turn, anchor]) => [anchor, turn]))
  const items = new Map<string, AgentJournalRenderItem>()
  const byTurn = new Map<string, AgentJournalRenderItem[]>()
  const workers = new Map<string, AgentJournalRenderItem>()
  for (const item of snapshot.items) {
    items.set(item.itemId, item)
    if (item.body.kind === 'agent-start') {
      workers.set(item.body.dispatchId, item)
    }
    const turnId =
      item.body.kind === 'turn'
        ? item.itemId
        : item.turnScope?.kind === 'turn'
          ? item.turnScope.turnItemId
          : null
    if (turnId) {
      const rows = byTurn.get(turnId) ?? []
      rows.push(item)
      byTurn.set(turnId, rows)
    }
  }
  // Compare each turn once, even when multiple operations joined it.
  for (const [id, rows] of byTurn) {
    const previous = previousTurns?.get(id)
    if (previous && sameRows(previous, rows)) {
      byTurn.set(id, previous)
    }
  }

  const operationTurns = new Map<string, string | null>()
  function turnOf(operationId: string): string | null {
    const known = operationTurns.get(operationId)
    if (known !== undefined) {
      return known
    }
    const submission = submissionOf(snapshot, operationId)
    const clientKey = agentJournalSubmissionKey(submission?.clientMessageId ?? operationId)
    const providerKey = submission?.providerItemId ?? ''
    const prompt = items.get(clientKey) ?? items.get(providerKey)
    const id =
      prompt?.turnScope?.kind === 'turn'
        ? prompt.turnScope.turnItemId
        : (openedBy.get(clientKey) ??
          openedBy.get(providerKey) ??
          submission?.answeredInTurn?.turnItemId ??
          null)
    operationTurns.set(operationId, id)
    return id
  }

  const workerReads = new Map<string, WorkerRead>()
  return {
    byTurn,
    read(operationId: string, workerDispatchIds: readonly string[] = noWorkers) {
      const id = turnOf(operationId)
      if (id === null) {
        return noItems
      }
      const rows = byTurn.get(id) ?? noItems
      if (workerDispatchIds.length === 0) {
        return rows
      }
      const previous = workerReads.get(operationId)
      if (previous && sameRows(previous.ids, workerDispatchIds)) {
        return previous.rows
      }
      const attached = workerDispatchIds.flatMap((key) => workers.get(key) ?? [])
      const retained = retainedWorkerReads?.get(rows)
      const prior = retained?.get(operationId)
      const entry =
        prior && sameRows(prior.ids, workerDispatchIds) && sameRows(prior.attached, attached)
          ? prior
          : { ids: workerDispatchIds, attached, rows: [...rows, ...attached] }
      workerReads.set(operationId, entry)
      if (retained) {
        retained.set(operationId, entry)
      } else if (rows !== noItems) {
        retainedWorkerReads?.set(rows, new Map([[operationId, entry]]))
      }
      return entry.rows
    }
  }
}

/** A room operation's native turn rows plus the workers it started. */
export function indexBotGroupJournal(
  snapshot: GroupJournal,
  turnAnchors?: ReadonlyMap<string, string>
) {
  return buildBotGroupJournal(snapshot, turnAnchors).read
}

/** The group operation whose message opened this turn, if one did. */
export function botGroupTurnOperation(snapshot: GroupJournal, turnItemId: string): string | null {
  const anchor = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions).get(turnItemId)
  const submission = snapshot.submissions.find(
    (submission) =>
      submission.answeredInTurn?.turnItemId === turnItemId ||
      (anchor !== undefined &&
        (submission.providerItemId === anchor ||
          agentJournalSubmissionKey(submission.clientMessageId) === anchor))
  )
  return submission ? (submission.queuedMessageId ?? submission.clientMessageId) : null
}

/** The session took this operation in, so a turn with no loaded rows is older than the window,
 *  not still queued or refused. */
export function botGroupOperationAdmitted(snapshot: GroupJournal, operationId: string): boolean {
  return submissionOf(snapshot, operationId)?.dispatchState === 'accepted'
}

export function createBotGroupJournalIndexer() {
  // Unloaded root rows release their combined projections with the journal snapshots that held them.
  const retainedWorkerReads: WorkerReadsByTurn = new WeakMap()
  let previous:
    | {
        snapshot: GroupJournal
        anchors: ReadonlyMap<string, string> | undefined
        index: ReturnType<typeof buildBotGroupJournal>
      }
    | undefined
  return (snapshot: GroupJournal, turnAnchors?: ReadonlyMap<string, string>) => {
    if (
      previous?.snapshot.items === snapshot.items &&
      previous.snapshot.submissions === snapshot.submissions &&
      previous.anchors === turnAnchors
    ) {
      return previous.index.read
    }
    const index = buildBotGroupJournal(
      snapshot,
      turnAnchors,
      previous?.index.byTurn,
      retainedWorkerReads
    )
    previous = { snapshot, anchors: turnAnchors, index }
    return index.read
  }
}

export function botGroupTurnItems(
  snapshot: GroupJournal,
  operationId: string,
  workerDispatchIds: readonly string[] = []
): AgentJournalRenderItem[] {
  return indexBotGroupJournal(snapshot)(operationId, workerDispatchIds)
}

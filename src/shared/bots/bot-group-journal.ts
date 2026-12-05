import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { structuredAgentTurnAnchors } from '../native-chat/transcript/turns/native-chat-turn-membership'

type GroupJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

const submissionIndexes = new WeakMap<
  readonly AgentJournalSubmission[],
  ReadonlyMap<string, AgentJournalSubmission>
>()

function indexedSubmissionOf(snapshot: GroupJournal, operationId: string) {
  // A queued card sent again keeps its id; its latest attempt is the one that counts.
  let index = submissionIndexes.get(snapshot.submissions)
  if (!index) {
    const byId = new Map<string, AgentJournalSubmission>()
    for (const submission of snapshot.submissions) {
      byId.set(submission.clientMessageId, submission)
      if (submission.queuedMessageId !== undefined) {
        byId.set(submission.queuedMessageId, submission)
      }
    }
    index = byId
    submissionIndexes.set(snapshot.submissions, index)
  }
  return index.get(operationId)
}

function latestSubmissionOf(snapshot: GroupJournal, operationId: string) {
  return snapshot.submissions.findLast(
    (submission) =>
      submission.clientMessageId === operationId || submission.queuedMessageId === operationId
  )
}

function buildBotGroupJournalIndex(
  snapshot: GroupJournal,
  turnAnchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  ),
  readSubmission = indexedSubmissionOf
) {
  const openedBy = new Map([...turnAnchors].map(([turn, anchor]) => [anchor, turn]))
  const items = new Map<string, AgentJournalRenderItem>()
  const byTurn = new Map<string, AgentJournalRenderItem[]>()
  const workers = new Map<string, AgentJournalRenderItem>()
  let scopedTurnRecords: Set<string> | undefined
  let clearFloor = 0
  for (const item of snapshot.items) {
    items.set(item.itemId, item)
    if (item.body.kind === 'status' && item.body.contextClear !== undefined) {
      clearFloor = Math.max(clearFloor, item.sequence)
    }
    const scope = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
    if (scope !== undefined && scope !== item.itemId && isTurnRecord(item)) {
      scopedTurnRecords ??= new Set()
      scopedTurnRecords.add(scope)
    }
    if (item.body.kind === 'agent-start') {
      workers.set(item.body.dispatchId, item)
    }
    const turnId = item.body.kind === 'turn' ? item.itemId : scope
    if (turnId) {
      const rows = byTurn.get(turnId) ?? []
      rows.push(item)
      byTurn.set(turnId, rows)
    }
  }
  const readOperation = (operationId: string) => {
    const submission = readSubmission(snapshot, operationId)
    const promptKey = agentJournalSubmissionKey(submission?.clientMessageId ?? operationId)
    const providerId = submission?.providerItemId
    const prompt = items.get(promptKey) ?? (providerId ? items.get(providerId) : undefined)
    const turnId =
      (prompt?.turnScope?.kind === 'turn' ? prompt.turnScope.turnItemId : undefined) ??
      openedBy.get(promptKey) ??
      (providerId ? openedBy.get(providerId) : undefined) ??
      submission?.answeredInTurn?.turnItemId
    return { submission, prompt, turnId }
  }
  const itemsForOperation = (
    operationId: string,
    workerDispatchIds: readonly string[] = []
  ): AgentJournalRenderItem[] => {
    const { submission, turnId } = readOperation(operationId)
    if (submission?.dispatchState === 'accepted' && submission.answeredInTurn?.via === 'steer') {
      const turn = items.get(submission.answeredInTurn.turnItemId)
      return turn ? [turn] : []
    }
    return turnId
      ? [...(byTurn.get(turnId) ?? []), ...workerDispatchIds.flatMap((id) => workers.get(id) ?? [])]
      : []
  }
  return {
    itemsForOperation,
    readOperation,
    hasTurnRecord: (id: string) =>
      scopedTurnRecords?.has(id) === true || isTurnRecord(items.get(id)),
    clearFloor
  }
}

function isTurnRecord(item: AgentJournalRenderItem | undefined): boolean {
  return (
    item?.body.kind === 'turn' || (item?.body.kind === 'status' && item.body.turnLifecycle != null)
  )
}

export type BotGroupJournalLookup = Omit<
  ReturnType<typeof buildBotGroupJournalIndex>,
  'itemsForOperation'
>

/** Native chat's own turn attribution, read per group operation: the operation's turn rows plus
 *  the workers it started. */
export function indexBotGroupJournal(
  snapshot: GroupJournal,
  turnAnchors?: ReadonlyMap<string, string>
) {
  return buildBotGroupJournalIndex(snapshot, turnAnchors).itemsForOperation
}

/** The group operation whose message opened this turn, if one did. */
export function botGroupTurnOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
): string | null {
  const anchor = anchors.get(turnItemId)
  const submission = snapshot.submissions.find(
    (submission) =>
      submission.answeredInTurn?.via !== 'steer' &&
      (submission.answeredInTurn?.turnItemId === turnItemId ||
        (anchor !== undefined &&
          (submission.providerItemId === anchor ||
            agentJournalSubmissionKey(submission.clientMessageId) === anchor)))
  )
  return submission ? (submission.queuedMessageId ?? submission.clientMessageId) : null
}

/** The group operation of the newest turn through this one that a message opened: a turn the agent
 *  opened on its own, as a background task's end wakes it, continues the one before it. */
export function botGroupLatestOperation(snapshot: GroupJournal, turnItemId: string): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const turns = [...anchors.keys()]
  for (let at = turns.lastIndexOf(turnItemId); at >= 0; at--) {
    const operationId = botGroupTurnOperation(snapshot, turns[at], anchors)
    if (operationId) {
      return operationId
    }
  }
  return null
}

/** The session took this operation in, so a turn with no loaded rows is older than the window,
 *  not still queued or refused. */
export function botGroupOperationAdmitted(snapshot: GroupJournal, operationId: string): boolean {
  return indexedSubmissionOf(snapshot, operationId)?.dispatchState === 'accepted'
}

export function createBotGroupJournalIndexer() {
  const retained = new Map<string, AgentJournalRenderItem[]>()
  return (
    snapshot: GroupJournal,
    operationIds: readonly string[],
    turnAnchors?: ReadonlyMap<string, string>
  ) => {
    const allowed = new Set(operationIds)
    for (const id of retained.keys()) {
      if (!allowed.has(id)) {
        retained.delete(id)
      }
    }
    const { itemsForOperation: read, ...lookup } = buildBotGroupJournalIndex(snapshot, turnAnchors)
    const itemsForOperation = (operationId: string, workers: readonly string[] = []) => {
      const next = read(operationId, workers)
      const previous = retained.get(operationId)
      if (
        previous?.length === next.length &&
        next.every((item, index) => item === previous[index])
      ) {
        return previous
      }
      retained.set(operationId, next)
      return next
    }
    return Object.assign(itemsForOperation, lookup)
  }
}

/** A completed reply reads one operation from a fresh window. */
export function botGroupTurnItems(
  snapshot: GroupJournal,
  operationId: string,
  workerDispatchIds: readonly string[] = []
): AgentJournalRenderItem[] {
  return buildBotGroupJournalIndex(snapshot, undefined, latestSubmissionOf).itemsForOperation(
    operationId,
    workerDispatchIds
  )
}

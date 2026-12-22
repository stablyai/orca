import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionCommandTurn } from '../agent-session/view/structured-agent-session-command-turn-identity'
import { structuredAgentTurnAnchors } from '../native-chat/transcript/turns/native-chat-turn-membership'
import {
  botGroupSendOperation,
  indexTurnTakeovers,
  rowsOfTurn,
  takeoverStretch,
  turnTakeovers,
  type BotGroupTakesOver,
  type BotGroupTurnStretch
} from './bot-group-turn-takeovers'

export { botGroupSendOperation, type BotGroupTakesOver } from './bot-group-turn-takeovers'

type GroupJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

const submissionIndexes = new WeakMap<
  readonly AgentJournalSubmission[],
  ReadonlyMap<string, AgentJournalSubmission>
>()

export function indexedSubmissionOf(snapshot: GroupJournal, operationId: string) {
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
  readSubmission = indexedSubmissionOf,
  takesOver?: BotGroupTakesOver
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
    const rowTurn = prompt?.turnScope?.kind === 'turn' ? prompt.turnScope.turnItemId : undefined
    const sitsInTurnItDidNotOpen = rowTurn !== undefined && turnAnchors.get(rowTurn) !== promptKey
    const turnId =
      (sitsInTurnItDidNotOpen ? undefined : rowTurn) ??
      openedBy.get(promptKey) ??
      rowTurn ??
      (providerId ? openedBy.get(providerId) : undefined) ??
      submission?.answeredInTurn?.turnItemId
    return { submission, prompt, turnId }
  }
  const takeoversOf = indexTurnTakeovers(snapshot, turnAnchors, takesOver)
  const readTurn = (
    operationId: string,
    workerDispatchIds: readonly string[] = []
  ): BotGroupTurnStretch => {
    const { submission, turnId } = readOperation(operationId)
    const withWorkers = (stretch: BotGroupTurnStretch) => {
      if (!workerDispatchIds.length) {
        return stretch
      }
      return {
        ...stretch,
        items: [...stretch.items, ...workerDispatchIds.flatMap((id) => workers.get(id) ?? [])]
      }
    }
    if (submission?.dispatchState === 'accepted' && submission.answeredInTurn?.via === 'steer') {
      const steered = submission.answeredInTurn.turnItemId
      const rows = byTurn.get(steered) ?? []
      const takeovers = takeoversOf(steered, rows)
      if (takeovers.some((taken) => taken.operationId === operationId)) {
        return withWorkers(takeoverStretch(rows, steered, takeovers, operationId))
      }
      const turn = items.get(steered)
      // A person's post keeps its own end and reply even when its takeover rows aren't loaded.
      const openerKeepsTurn = takesOver?.(operationId, 'steer') !== true
      return { items: turn ? [turn] : [], ...(openerKeepsTurn ? { openerKeepsTurn } : {}) }
    }
    if (!turnId) {
      return { items: [] }
    }
    const rows = byTurn.get(turnId) ?? []
    const takeovers = takeoversOf(turnId, rows)
    return withWorkers(
      takeovers.length ? takeoverStretch(rows, turnId, takeovers, null) : { items: rows }
    )
  }
  return {
    readTurn,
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

export type BotGroupJournalLookup = Omit<ReturnType<typeof buildBotGroupJournalIndex>, 'readTurn'>

/** Native chat's own turn attribution, read per group operation: the operation's turn rows plus
 *  the workers it started. */
export function indexBotGroupJournal(
  snapshot: GroupJournal,
  turnAnchors?: ReadonlyMap<string, string>,
  takesOver?: BotGroupTakesOver
) {
  const { readTurn } = buildBotGroupJournalIndex(
    snapshot,
    turnAnchors,
    indexedSubmissionOf,
    takesOver
  )
  return (id: string, workers?: readonly string[]) => readTurn(id, workers).items
}

export function indexBotGroupTurnStretches(snapshot: GroupJournal, takesOver?: BotGroupTakesOver) {
  return buildBotGroupJournalIndex(snapshot, undefined, indexedSubmissionOf, takesOver).readTurn
}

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
 *  person post steered into it, whose reply the turn's end is. */
export function botGroupTurnOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions),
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

/** The group operation of the newest turn through this one that a message opened: a turn the agent
 *  opened on its own, as a background task's end wakes it, or Orca's continue opened, continues
 *  the one before it, past any compaction. */
export function botGroupLatestOperation(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): string | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const turns = [...anchors.keys()]
  for (let at = turns.lastIndexOf(turnItemId); at >= 0; at--) {
    const submission = turnSubmission(snapshot, turns[at], anchors)
    const command = submission && structuredAgentSessionCommandTurn(submission.clientMessageId)
    if (submission && !botGroupOrcaContinue(submission) && command?.itemId !== turns[at]) {
      return takesOver
        ? botGroupTurnOperation(snapshot, turns[at], anchors, takesOver)
        : botGroupSendOperation(submission)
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
  const retained = new Map<string, BotGroupTurnStretch>()
  return (
    snapshot: GroupJournal,
    operationIds: readonly string[],
    turnAnchors?: ReadonlyMap<string, string>,
    takesOver?: BotGroupTakesOver
  ) => {
    const allowed = new Set(operationIds)
    for (const id of retained.keys()) {
      if (!allowed.has(id)) {
        retained.delete(id)
      }
    }
    // A visible person steer can outlive its opener on a paged room. The host already checked the opener.
    const { readTurn, ...lookup } = buildBotGroupJournalIndex(
      snapshot,
      turnAnchors,
      indexedSubmissionOf,
      takesOver
        ? (id, role) => (role === 'opener' && !allowed.has(id)) || takesOver(id, role)
        : undefined
    )
    const stretch = (operationId: string, workers: readonly string[] = []) => {
      const next = readTurn(operationId, workers)
      const previous = retained.get(operationId)
      if (
        previous?.items.length === next.items.length &&
        previous.continuedBy === next.continuedBy &&
        previous.openerKeepsTurn === next.openerKeepsTurn &&
        next.items.every((item, index) => item === previous.items[index])
      ) {
        return previous
      }
      retained.set(operationId, next)
      return next
    }
    const itemsForOperation = (id: string, workers?: readonly string[]) =>
      stretch(id, workers).items
    return Object.assign(itemsForOperation, lookup, { stretch })
  }
}

/** A completed reply reads one operation from a fresh window. */
export function botGroupTurnItems(
  snapshot: GroupJournal,
  operationId: string,
  workerDispatchIds: readonly string[] = [],
  takesOver?: BotGroupTakesOver
): AgentJournalRenderItem[] {
  return buildBotGroupJournalIndex(snapshot, undefined, latestSubmissionOf, takesOver).readTurn(
    operationId,
    workerDispatchIds
  ).items
}

export type BotGroupLiveReader = ReturnType<typeof indexBotGroupJournal> & {
  stretch?: (operationId: string, workers?: readonly string[]) => BotGroupTurnStretch
}

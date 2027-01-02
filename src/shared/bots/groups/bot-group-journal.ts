import { agentJournalSubmissionKey } from '../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import { structuredAgentTurnAnchors } from '../../native-chat/transcript/turns/native-chat-turn-membership'
import {
  botGroupSendOperation,
  indexTurnTakeovers,
  joinContinuedTurns,
  takeoverStretch,
  type BotGroupTakesOver,
  type BotGroupTurnStretch,
  type GroupJournal
} from './bot-group-turn-takeovers'

import { botGroupTurnRows } from './bot-group-agent-switch-line'
import { botGroupOrcaContinue, indexAnsweredTurns } from './bot-group-turn-operations'

export { botGroupSendOperation } from './bot-group-turn-takeovers'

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
  takesOver?: BotGroupTakesOver,
  visibleOperations?: ReadonlySet<string>
) {
  const openedBy = new Map<string, string>()
  turnAnchors.forEach((anchor, turn) => openedBy.set(anchor, turn))
  const items = new Map<string, AgentJournalRenderItem>()
  const { byTurn, addRow } = botGroupTurnRows()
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
    addRow(turnId, item)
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
      // A follow-up still waiting to be read must not show the running turn as its own.
      (submission?.dispatchState === 'pending' ? undefined : rowTurn) ??
      (providerId ? openedBy.get(providerId) : undefined) ??
      submission?.answeredInTurn?.turnItemId
    return { submission, prompt, turnId }
  }
  const continues = snapshot.submissions.filter(botGroupOrcaContinue)
  const { openers, steers, takeoversOf } = indexTurnTakeovers(
    snapshot,
    turnAnchors,
    takesOver,
    continues.length > 0
  )
  const carriedOn = new Map<string, AgentJournalRenderItem[][]>()
  let turnPresence: Map<readonly AgentJournalRenderItem[], boolean> | undefined
  function hasTurn(rows: readonly AgentJournalRenderItem[]): boolean {
    turnPresence ??= new Map()
    const known = turnPresence.get(rows)
    if (known !== undefined) {
      return known
    }
    const recorded = rows.some((row) => row.body.kind === 'turn')
    turnPresence.set(rows, recorded)
    return recorded
  }
  const continuationOwners = new Map<string, string>()
  const answeredTurns = continues.length
    ? indexAnsweredTurns(turnAnchors, openers, items)
    : undefined
  for (const send of continues) {
    const { turnId } = readOperation(send.clientMessageId)
    const answered = turnId && answeredTurns?.get(turnId)
    const opener = answered && openers.get(answered)
    if (opener) {
      const takeover = takeoversOf(answered, byTurn.get(answered) ?? []).at(-1)
      const operation = takeover?.operationId ?? botGroupSendOperation(opener)
      const rows = byTurn.get(turnId)
      if (rows) {
        const turns = carriedOn.get(operation) ?? []
        turns.push(rows)
        carriedOn.set(operation, turns)
      }
      continuationOwners.set(turnId, operation)
    }
  }
  const fallbackSteers = new Map<string, string>()
  if (visibleOperations) {
    for (const [id, sends] of steers) {
      const turn = items.get(id)?.body
      if (turn?.kind !== 'turn' || turn.state !== 'running') {
        continue
      }
      const fallback = sends.findLast((send) => {
        const operation = botGroupSendOperation(send)
        return visibleOperations.has(operation) && readSubmission(snapshot, operation) === send
      })
      if (fallback) {
        fallbackSteers.set(id, botGroupSendOperation(fallback))
      }
    }
  }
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
      const opener = openers.get(steered)
      const owner =
        continuationOwners.get(steered) ??
        takeovers.at(-1)?.operationId ??
        (opener && botGroupSendOperation(opener))
      const visibleOwner =
        owner !== undefined && visibleOperations?.has(owner) ? owner : fallbackSteers.get(steered)
      const workingElsewhere =
        openerKeepsTurn &&
        visibleOwner !== undefined &&
        visibleOwner !== operationId &&
        turn?.body.kind === 'turn' &&
        turn.body.state === 'running'
      return {
        items: turn ? [turn] : [],
        ...(openerKeepsTurn ? { openerKeepsTurn } : {}),
        ...(workingElsewhere ? { workingElsewhere } : {})
      }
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
    readTurn: (operationId: string, workerDispatchIds?: readonly string[]) => {
      const cut = readTurn(operationId, workerDispatchIds)
      const turns = carriedOn.get(operationId)
      return turns ? joinContinuedTurns(cut, turns, hasTurn) : cut
    },
    // Paging only needs one row and must ignore workers retained by stretch.
    hasTurnRows: (id: string) =>
      readTurn(id).items.length > 0 || carriedOn.get(id)?.some(hasTurn) === true,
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
  'readTurn' | 'hasTurnRows'
>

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
      (id, role) =>
        takesOver !== undefined && ((role === 'opener' && !allowed.has(id)) || takesOver(id, role)),
      allowed
    )
    const stretch = (operationId: string, workers: readonly string[] = []) => {
      const next = readTurn(operationId, workers)
      const previous = retained.get(operationId)
      if (
        previous?.items.length === next.items.length &&
        previous.continuedBy === next.continuedBy &&
        previous.openerKeepsTurn === next.openerKeepsTurn &&
        previous.workingElsewhere === next.workingElsewhere &&
        previous.carryingOn === next.carryingOn &&
        next.items.every((item, index) => item === previous.items[index])
      ) {
        return previous
      }
      retained.set(operationId, next)
      return next
    }
    const itemsForOperation = (id: string, workers?: readonly string[]) =>
      stretch(id, workers).items
    // `readTurn` skips the retained rows, so a check without workers never replaces a drawn turn's.
    return Object.assign(itemsForOperation, lookup, { stretch, readTurn })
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

/** A mounted session's reader, which also finds a message's latest attempt. */
export type BotGroupSessionTurnReader = ReturnType<ReturnType<typeof createBotGroupJournalIndexer>>

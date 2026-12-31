import {
  needsDshResultPairing,
  reconcileDshTaskFailures
} from '../journal/agent-session-journal-dsh-results'
import type { AgentJournalCursor } from '../journal/agent-session-journal-identity'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../journal/agent-session-journal-item-key'
import { selectAgentSessionCurrentRequests } from '../requests/agent-session-current-requests'
import {
  agentJournalSubmissionReturnedToCard,
  isQueuedAgentJournalSubmission
} from '../requests/agent-session-queued-submission'
import { collapseProviderRetryRuns } from '../../native-chat/transcript/notices/native-chat-provider-retry-runs'
import {
  keepStoppedSendsInSendOrder,
  placeStoppedSends,
  withStopRowsAfterStoppedSends
} from '../../native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import { compareNativeChatTranscriptMessages } from '../../native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { dispatchWasWithdrawn } from '../requests/structured-agent-session-dispatch-rejection'
import {
  isStructuredAgentSessionStartFailureRow,
  structuredAgentSessionStartFailureRowIdentity
} from '../failures/structured-agent-session-start-failure-row-key'
import { readAgentSessionOrcaStop } from '../lifecycle/stopping/agent-session-orca-stop'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE
} from '../lifecycle/stopping/agent-session-restart-continuation'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import { isCrossProviderHarnessSwitchStatus } from '../lifecycle/provider-switch/agent-session-provider-switch'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'
import {
  deliveredAgentMailRow,
  structuredAgentSessionEchoRows
} from './structured-agent-session-echo-rows'
import {
  clearedAutomationResultIds,
  withAutomationResultMarks
} from '../../bots/automations/bot-automation-result-marks'
import { structuredAgentSessionUnreadSteers } from './structured-agent-session-unread-steers'
import { isActionableStructuredAgentSessionPrompt } from './structured-agent-session-live-turn'
import {
  agentSessionContextSequenceFor,
  isAgentSessionContextClear
} from '../conversation-context/agent-session-context-clear'

/** Client echo until host publication; an acknowledged read past recordedCursor supersedes it. */
export type StructuredAgentSessionOptimisticMessage = {
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Null when this client did not make the send and nothing dates it. */
  queuedAt: number | null
  phase?: 'sending' | 'recorded' | 'unconfirmed'
  recordedCursor?: AgentJournalCursor
  /** In-memory placement captured at Send, independent of any acknowledgement. */
  afterSequence?: number
  options?: Readonly<Record<string, string>>
  /** Sent while the chat read Stopping: drawn after the turn being stopped. */
  sentWhileStopping?: true
  /** A steer the host holds until the running turn takes it in. */
  steers?: true
}

export function structuredAgentSessionCommandItemIds(
  items: readonly AgentJournalRenderItem[]
): Set<string> {
  return new Set(
    items
      .filter((item) => item.body.kind === 'message' && item.body.command)
      .map((item) => item.itemId)
  )
}

/** Rejected sends shown as unsent in submission order; withdrawals use stop notices, queued handoffs/cards keep their cards,
 * and commands carry rejection in their own reply. `resent`: rejected sends a later copy stands in for. */
export function structuredAgentSessionRejectedShownInPlace(
  submissions: readonly AgentJournalSubmission[],
  commandItemIds: ReadonlySet<string>,
  clearSequences: readonly number[] = []
): { shown: Set<string>; resent: Set<string> } {
  const latest = new Map<string, number>()
  const later = Array.from<number | undefined>({ length: submissions.length })
  const scopeKey = (submission: AgentJournalSubmission) =>
    JSON.stringify([
      agentSessionContextSequenceFor(submission.acceptedSequence ?? 0, clearSequences),
      submission.payloadFingerprint
    ])
  for (let index = submissions.length - 1; index >= 0; index--) {
    const submission = submissions[index]
    const key = scopeKey(submission)
    later[index] = latest.get(key)
    if (!dispatchWasWithdrawn(submission)) {
      latest.set(key, Math.max(latest.get(key) ?? -Infinity, submission.submittedAt))
    }
  }
  const shown = new Set<string>()
  const resent = new Set<string>()
  for (const [index, submission] of submissions.entries()) {
    const { resolvedAt } = submission
    if (
      submission.dispatchState !== 'rejected' ||
      dispatchWasWithdrawn(submission) ||
      // Persist card ownership on the send so editing/deleting the card cannot resurrect its row.
      agentJournalSubmissionReturnedToCard(submission) ||
      commandItemIds.has(agentJournalSubmissionKey(submission.clientMessageId))
    ) {
      continue
    }
    // Collapses resends of a rejected message: past Retries resent it under a new id, and the
    // host re-delivers its own messages under new ids. Only a later copy sent once the rejection
    // was known counts, so a repeat sent before it is kept.
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    if (resolvedAt !== null && later[index] !== undefined && later[index] >= resolvedAt) {
      resent.add(key)
    } else {
      shown.add(key)
    }
  }
  return { shown, resent }
}

/** Start-failure rows answering these sends, each with its send: after one, before the next send.
 *  The resend's own outcome replaces them, as its copy replaces the send. */
function startFailureRowsAfter(
  items: readonly AgentJournalRenderItem[],
  sends: ReadonlySet<string>
): Map<string, string> {
  const rows = new Map<string, string>()
  let answered: string | undefined
  for (const item of items) {
    if (item.body.kind === 'message' && item.body.role === 'user' && isRootAgentJournalItem(item)) {
      answered = sends.has(item.itemId) ? item.itemId : undefined
    } else if (answered !== undefined && isStructuredAgentSessionStartFailureRow(item.itemId)) {
      rows.set(item.itemId, answered)
    }
  }
  return rows
}

function isRejectedRestartContinuationSend(
  body: Extract<AgentJournalRenderItem['body'], { kind: 'message' }>,
  sub: AgentJournalSubmission | undefined
): sub is AgentJournalSubmission {
  return (
    body.origin === 'restart-continuation' &&
    !body.command &&
    sub?.dispatchState === 'rejected' &&
    sub.origin !== 'client' &&
    !sub.answeredInTurn &&
    !dispatchWasWithdrawn(sub) &&
    !agentJournalSubmissionReturnedToCard(sub)
  )
}

function matchesRestartStartFailure(
  item: AgentJournalRenderItem,
  stopTurnId: string,
  clientMessageId: string,
  keyedSend: ReadonlyMap<string, string>
): boolean {
  return (
    isStructuredAgentSessionStartFailureRow(item.itemId) &&
    item.turnScope?.kind !== 'unknown' &&
    (item.turnScope?.kind !== 'turn' ||
      stopTurnId === '' ||
      item.turnScope.turnItemId === stopTurnId) &&
    (keyedSend.get(item.itemId) ?? clientMessageId) === clientMessageId
  )
}

function restartStopBoundaryTurnId(item: AgentJournalRenderItem): string | undefined {
  if (item.body.kind !== 'status') {
    return undefined
  }
  const stop = readAgentSessionOrcaStop(item.body.orcaStop)
  if (!stop || stop.cause === 'move') {
    return undefined
  }
  return item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : ''
}

/** Start-failure rows answering a rejected restart continuation after a non-move stop.
 *  Stops at new work, incompatible scope, mismatched start keys, or multiple failures for one attempt. */
function restartStartFailureRows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  submissionsByItemId: ReadonlyMap<string, AgentJournalSubmission>
): Map<string, string> | undefined {
  const keyedSend = new Map(
    submissions.map((s) => [
      agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(s.clientMessageId)),
      s.clientMessageId
    ])
  )
  const rows = new Map<string, string>()
  let stopTurnId: string | undefined
  let attempt: { itemId: string; clientMessageId: string; failureId?: string } | undefined
  const reset = () => {
    stopTurnId = undefined
    attempt = undefined
  }
  for (const item of items) {
    const { body } = item
    if (
      isAgentSessionContextClear(body) ||
      isCrossProviderHarnessSwitchStatus(body) ||
      (readAgentJournalTurn(body) && isRootAgentJournalItem(item))
    ) {
      reset()
    } else if (body.kind === 'status') {
      if (readAgentSessionOrcaStop(body.orcaStop)) {
        stopTurnId = restartStopBoundaryTurnId(item)
        attempt = undefined
      } else if (
        body.text === AGENT_SESSION_RESTART_CONTINUATION_NOTE ||
        body.text === AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE
      ) {
        reset()
      } else if (
        stopTurnId !== undefined &&
        attempt !== undefined &&
        matchesRestartStartFailure(item, stopTurnId, attempt.clientMessageId, keyedSend)
      ) {
        if (attempt.failureId !== undefined) {
          rows.delete(attempt.failureId)
          attempt = undefined
        } else {
          attempt.failureId = item.itemId
          rows.set(item.itemId, attempt.itemId)
        }
      }
    } else if (body.kind === 'message' && body.role === 'user' && isRootAgentJournalItem(item)) {
      const sub = submissionsByItemId.get(item.itemId)
      if (stopTurnId !== undefined && isRejectedRestartContinuationSend(body, sub)) {
        attempt = { itemId: item.itemId, clientMessageId: sub.clientMessageId }
      } else {
        reset()
      }
    } else if (isRootAgentJournalItem(item)) {
      const inTurn =
        stopTurnId && item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === stopTurnId
      if (!inTurn) {
        reset()
      }
    }
  }
  return rows.size > 0 ? rows : undefined
}

/** Start-failure rows hidden because a later resend replaced the rejected send they answered. */
export function structuredAgentSessionReplacedStartFailureRowIds(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): Set<string> {
  if (!submissions.some((submission) => submission.dispatchState === 'rejected')) {
    return new Set()
  }
  const { resent } = structuredAgentSessionRejectedShownInPlace(
    submissions,
    structuredAgentSessionCommandItemIds(items),
    items.filter((item) => isAgentSessionContextClear(item.body)).map((item) => item.sequence)
  )
  return resent.size > 0 ? new Set(startFailureRowsAfter(items, resent).keys()) : resent
}

export function projectStructuredAgentSessionMessages(
  items: readonly AgentJournalRenderItem[],
  optimistic: readonly StructuredAgentSessionOptimisticMessage[],
  submissions: readonly AgentJournalSubmission[],
  projectItems = projectStructuredItemsToNativeChat
): NativeChatMessage[] {
  return projectStructuredAgentSessionMessageRows(items, optimistic, submissions, projectItems)
    .output
}

export type StructuredAgentSessionItemProjector = (
  items: readonly AgentJournalRenderItem[]
) => NativeChatMessage[]

export type StructuredAgentSessionMessageRows = {
  output: NativeChatMessage[]
  /** Rows before the held cards and optimistic echoes. */
  conversationEnd: number
  hasStoppedSends: boolean
  hasUnreadSteers: boolean
}

export function projectStructuredAgentSessionMessageRows(
  items: readonly AgentJournalRenderItem[],
  optimistic: readonly StructuredAgentSessionOptimisticMessage[],
  submissions: readonly AgentJournalSubmission[],
  projectItems: StructuredAgentSessionItemProjector
): StructuredAgentSessionMessageRows {
  // Keep stopped-before-start sends in conversation history; queued handoffs stay in their cards.
  const stoppedBeforeStart = new Map(
    submissions
      .filter(
        (submission) => dispatchWasWithdrawn(submission) && submission.queuedMessageId === undefined
      )
      .map((submission) => [agentJournalSubmissionKey(submission.clientMessageId), submission])
  )
  // Other rejections are ledger-only unless explicitly shown in place as unsent.
  const rejected = new Set(
    submissions
      .filter((submission) => submission.dispatchState === 'rejected')
      .map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
      .filter((itemId) => !stoppedBeforeStart.has(itemId))
  )
  // Avoid placement work on every stream commit when no stopped sends exist.
  const placement =
    stoppedBeforeStart.size > 0 ? placeStoppedSends(items, submissions, stoppedBeforeStart) : null
  const { shown: inPlace, resent } =
    rejected.size === 0 && stoppedBeforeStart.size === 0
      ? { shown: new Set<string>(), resent: new Set<string>() }
      : structuredAgentSessionRejectedShownInPlace(
          submissions,
          structuredAgentSessionCommandItemIds(items),
          items.filter((item) => isAgentSessionContextClear(item.body)).map((item) => item.sequence)
        )
  const replacedFailures = resent.size > 0 ? startFailureRowsAfter(items, resent) : resent
  // Only a client's send is the person's message; Orca's own, such as a restart continuation, is hidden.
  const unsentByPerson = (inPlace.size > 0 ? submissions : [])
    .filter((submission) => submission.origin === 'client')
    .map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
    .filter((itemId) => inPlace.has(itemId))
  const unsentFailures =
    unsentByPerson.length > 0 ? startFailureRowsAfter(items, new Set(unsentByPerson)) : undefined
  const visibleItems: AgentJournalRenderItem[] = []
  const unsentItems: AgentJournalRenderItem[] = []
  let pairDshResults = false
  for (const item of items) {
    if (inPlace.has(item.itemId)) {
      unsentItems.push(item)
    } else if (!rejected.has(item.itemId) && !replacedFailures.has(item.itemId)) {
      visibleItems.push(item)
      pairDshResults ||= needsDshResultPairing(item)
    }
  }
  if (pairDshResults) {
    reconcileDshTaskFailures(visibleItems)
  }
  const journalled = new Set(
    optimistic.length > 0 ? visibleItems.map((item) => item.itemId) : undefined
  )
  const submissionsByItemId = new Map(
    submissions.map((submission) => [
      agentJournalSubmissionKey(submission.clientMessageId),
      submission
    ])
  )
  const restartFailures =
    rejected.size > 0 ? restartStartFailureRows(items, submissions, submissionsByItemId) : undefined
  const unreadSteers = structuredAgentSessionUnreadSteers(visibleItems, submissions)
  const clearedNotes = clearedAutomationResultIds(visibleItems)
  const delivered: NativeChatMessage[] = []
  const held: NativeChatMessage[] = []
  const shownStopped = new Set<string>()
  let moved = false
  for (const row of projectItems(visibleItems)) {
    const submission = submissionsByItemId.get(row.id)
    const message: NativeChatMessage =
      submission?.dispatchState === 'pending' || submission?.dispatchState === 'unknown'
        ? {
            ...row,
            deliveryState: submission.dispatchState,
            ...(unreadSteers.has(row.id) ? { unreadSteer: true as const } : {}),
            ...(submission.queuedMessageId ? { queuedMessageId: submission.queuedMessageId } : {})
          }
        : submission?.queuedMessageId && row.from
          ? deliveredAgentMailRow(row, submission.queuedMessageId)
          : withFailureOrStopMark(row, submission, unsentFailures, restartFailures)
    // Until handover, queued sends have no conversation position.
    if (
      submission &&
      submission.queuedMessageId === undefined &&
      isQueuedAgentJournalSubmission(submission)
    ) {
      held.push({ ...message, queued: true })
    } else if (!placement || !stoppedBeforeStart.has(message.id)) {
      delivered.push(withAutomationResultMarks(message, clearedNotes))
    } else {
      const { opensTurn, position } = placement(message.id)
      moved ||= position !== undefined
      // An opener’s interrupted turn already reports its stop; do not add another notice.
      if (!opensTurn) {
        shownStopped.add(message.id)
      }
      delivered.push({
        ...message,
        stoppedBeforeStart: true,
        ...(position ? { journalPosition: position } : {})
      })
    }
  }
  if (shownStopped.size > 0) {
    moved = keepStoppedSendsInSendOrder(delivered, stoppedBeforeStart, shownStopped) || moved
  }
  const ordered = moved
    ? Array.from(collapseProviderRetryRuns(delivered)).sort(compareNativeChatTranscriptMessages)
    : collapseProviderRetryRuns(delivered)
  const conversation =
    shownStopped.size > 0 ? withStopRowsAfterStoppedSends(ordered, shownStopped) : ordered
  // Merge unsent rows at journal positions after stop grouping so each run retains one stop notice.
  const placed =
    unsentItems.length > 0
      ? withRowsAtJournalPlaces(
          conversation,
          projectItems(unsentItems).map((message) => ({ ...message, unsent: true as const }))
        )
      : conversation
  const output = [
    ...placed,
    // Held cards follow the conversation outside its runs.
    ...held,
    // Host rows supersede client echoes under either client or provider IDs.
    ...structuredAgentSessionEchoRows(optimistic, journalled, submissionsByItemId)
  ]
  return {
    output,
    conversationEnd: placed.length,
    hasStoppedSends: stoppedBeforeStart.size > 0,
    hasUnreadSteers: unreadSteers.size > 0
  }
}

/** Merge placed rows in journal order so clients rendering the list directly need no sort. */
function withRowsAtJournalPlaces(
  rows: readonly NativeChatMessage[],
  placed: NativeChatMessage[]
): NativeChatMessage[] {
  placed.sort(compareNativeChatTranscriptMessages)
  const merged: NativeChatMessage[] = []
  let next = 0
  for (const row of rows) {
    while (next < placed.length && compareNativeChatTranscriptMessages(placed[next], row) < 0) {
      merged.push(placed[next++])
    }
    merged.push(row)
  }
  return merged.concat(placed.slice(next))
}

export type StructuredPromptItem = AgentJournalRenderItem & {
  body: Extract<AgentJournalRenderItem['body'], { kind: 'approval' | 'question' }>
}

/** Offer pending prompts, respecting the host’s actionable-wait declaration when available. */
export function pendingStructuredSessionPrompts({
  journalItems,
  currentRequests,
  actionablePromptIds
}: {
  journalItems: readonly AgentJournalRenderItem[]
  currentRequests?: readonly AgentJournalRenderItem[]
  actionablePromptIds?: readonly string[]
}): StructuredPromptItem[] {
  return selectAgentSessionCurrentRequests({ items: journalItems, currentRequests }).filter(
    (item): item is StructuredPromptItem =>
      (item.body.kind === 'approval' || item.body.kind === 'question') &&
      item.body.resolution.state === 'pending' &&
      isActionableStructuredAgentSessionPrompt(item.itemId, actionablePromptIds)
  )
}

/** Annotate a failed-start row with the send it answered, or mark an unanswered steer. */
function withFailureOrStopMark(
  row: NativeChatMessage,
  submission: AgentJournalSubmission | undefined,
  unsentFailures: ReadonlyMap<string, string> | undefined,
  restartFailures: ReadonlyMap<string, string> | undefined
): NativeChatMessage {
  const answersUnsent = unsentFailures?.get(row.id)
  if (answersUnsent !== undefined) {
    return { ...row, answersUnsent }
  }
  const answersRestartContinuation = restartFailures?.get(row.id)
  if (answersRestartContinuation !== undefined) {
    return { ...row, answersRestartContinuation }
  }
  return withNotAnswered(row, submission)
}

/** A steer a Stop or a close cut off before the agent read it; other marker values are ignored. */
function withNotAnswered(
  row: NativeChatMessage,
  submission: AgentJournalSubmission | undefined
): NativeChatMessage {
  const notAnswered = submission?.dispatchState === 'accepted' ? submission.notAnswered : undefined
  return notAnswered === 'stop' || notAnswered === 'close' ? { ...row, notAnswered } : row
}

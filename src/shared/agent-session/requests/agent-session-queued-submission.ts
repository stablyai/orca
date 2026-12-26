import {
  readAgentSessionFailureFact,
  readWholeAgentSessionFailureFact
} from '../failures/agent-session-failure'
import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'

/** Accepted but not handed over proves unwritten; only delivery/rejection can follow, never doubt. */
export function isQueuedAgentJournalSubmission(
  submission: Pick<AgentJournalSubmission, 'handoverRecorded' | 'dispatchState' | 'handedOverAt'>
): boolean {
  return (
    submission.handoverRecorded === true &&
    submission.dispatchState === 'pending' &&
    submission.handedOverAt === undefined
  )
}

/** Prove no delivery from a host-held send or explicit settlement proof; older hosts sent immediately, so missing handover there proves nothing. */
export function agentJournalSubmissionProvenUnwritten(
  submission: Pick<
    AgentJournalSubmission,
    'handoverRecorded' | 'handedOverAt' | 'rejection' | 'answeredInTurn'
  >
): boolean {
  return (
    (submission.handoverRecorded === true && submission.handedOverAt === undefined) ||
    (readAgentSessionFailureFact(submission.rejection)?.neverReachedAgent === true &&
      !submission.answeredInTurn)
  )
}

export type AgentJournalCardSubmission = Pick<
  AgentJournalSubmission,
  | 'clientMessageId'
  | 'dispatchState'
  | 'queuedMessageId'
  | 'keptAsQueuedMessageId'
  | 'origin'
  | 'usageLimitContinuation'
  | 'handoverRecorded'
  | 'handedOverAt'
  | 'answeredInTurn'
  | 'rejection'
>

/** Only a rejected host refill with delivery ruled out may expose its original usage cut. */
export function refusedUsageLimitRefill(send: AgentJournalCardSubmission) {
  const tag = send.usageLimitContinuation
  if (
    send.origin === 'host' &&
    tag?.resetFromSwitch === false &&
    tag.turnItemId &&
    (tag.resetsAt === undefined || (Number.isFinite(tag.resetsAt) && tag.resetsAt > 0)) &&
    send.dispatchState === 'rejected' &&
    send.handoverRecorded === true &&
    !send.answeredInTurn &&
    !agentJournalSubmissionReturnedToCard(send) &&
    (send.handedOverAt === undefined ||
      readWholeAgentSessionFailureFact(send.rejection)?.neverReachedAgent === true)
  ) {
    return tag
  }
  return undefined
}

/** A refused send its queued card took back: the card, not this row, now holds the request. */
export function agentJournalSubmissionReturnedToCard(
  submission: Omit<AgentJournalCardSubmission, 'clientMessageId'>
): boolean {
  return (
    submission.dispatchState === 'rejected' &&
    (submission.queuedMessageId !== undefined || submission.keptAsQueuedMessageId !== undefined)
  )
}

/** Journal item ids of refused sends their queued cards took back. */
export function agentJournalCardReturnedItemIds(
  submissions: readonly AgentJournalCardSubmission[]
): Set<string> {
  const ids = new Set<string>()
  for (const submission of submissions) {
    if (agentJournalSubmissionReturnedToCard(submission)) {
      ids.add(agentJournalSubmissionKey(submission.clientMessageId))
    }
  }
  return ids
}

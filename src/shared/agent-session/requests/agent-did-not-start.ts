import { readAgentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
import { agentJournalSubmissionProvenUnwritten } from './agent-session-queued-submission'

/** Rejections that mean the agent never finished starting: the start passed its limit or was stopped
 *  while starting (`hostStopped`), or the agent exited or failed while starting. */
export const AGENT_DID_NOT_START_KINDS: ReadonlySet<string> = new Set([
  'hostStopped',
  'providerStartFailed',
  'startFailed'
])

/** A refused send whose agent never started and never saw it: rejected with a start failure, proven
 *  never handed over, and answered in no turn. A start failure after handover proves nothing. */
export function agentSubmissionNeverStarted(
  submission: Pick<
    AgentJournalSubmission,
    'dispatchState' | 'rejection' | 'handoverRecorded' | 'handedOverAt' | 'answeredInTurn'
  >
): boolean {
  const kind = readAgentSessionFailureFact(submission.rejection)?.kind
  return (
    submission.dispatchState === 'rejected' &&
    kind !== undefined &&
    AGENT_DID_NOT_START_KINDS.has(kind) &&
    !submission.answeredInTurn &&
    agentJournalSubmissionProvenUnwritten(submission)
  )
}

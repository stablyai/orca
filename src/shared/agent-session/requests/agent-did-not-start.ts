import { readAgentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
import { classifyDispatchRejection } from './structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionProvenUnwritten } from './agent-session-queued-submission'

/** A refused send its agent never saw because the agent did not start: the rejection is a start
 *  failure, or `hostStopped` (Orca stopped a start that hung), and the journal proves the send was
 *  never handed over and answered in no turn. `hostStopped` alone proves nothing, since Orca also
 *  writes it for host stops outside a start; the journal check is what narrows it. */
export function agentSubmissionNeverHandedOver(
  submission: Pick<
    AgentJournalSubmission,
    | 'dispatchState'
    | 'reason'
    | 'rejection'
    | 'handoverRecorded'
    | 'handedOverAt'
    | 'answeredInTurn'
  >
): boolean {
  return (
    submission.dispatchState === 'rejected' &&
    (classifyDispatchRejection(submission).category === 'startFailed' ||
      readAgentSessionFailureFact(submission.rejection)?.kind === 'hostStopped') &&
    !submission.answeredInTurn &&
    agentJournalSubmissionProvenUnwritten(submission)
  )
}

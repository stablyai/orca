import { readAgentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
import { classifyDispatchRejection } from './structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionProvenUnwritten } from './agent-session-queued-submission'

// Orca also writes these outside a start, so alone they prove nothing; the journal check narrows them.
const HOST_SIDE_REFUSALS: ReadonlySet<string> = new Set([
  'hostStopped',
  'providerExited',
  'hostFault',
  'hostDiskFull'
])

/** A refused send its agent never saw because the agent did not start: the rejection is a start
 *  failure, or a host-side stop (a hung start Orca stopped, the provider exiting, a host fault), and
 *  the journal proves the send was never handed over and answered in no turn, so the mail lane
 *  still holds it. */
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
      HOST_SIDE_REFUSALS.has(readAgentSessionFailureFact(submission.rejection)?.kind ?? '')) &&
    !submission.answeredInTurn &&
    agentJournalSubmissionProvenUnwritten(submission)
  )
}

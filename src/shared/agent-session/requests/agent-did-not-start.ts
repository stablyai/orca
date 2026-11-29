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

/** A refused send its agent never saw, refused for a reason a later start can clear. The proof is the
 *  journal's: proven never handed over (`agentJournalSubmissionProvenUnwritten`) and answered in no
 *  turn. The kinds only narrow which refusals may clear; `hostStopped` alone proves nothing, since
 *  Orca also writes it for host stops outside a start. */
export function agentSubmissionNeverHandedOver(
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

import type { AgentJournalApprovalItem } from '../../journal/agent-session-journal-types'
import { isNewerApprovalSubject } from './agent-session-approval-subject'

/** Typed on an approval card; the host takes this many characters (64 KiB at 4 bytes each). */
export const APPROVAL_DECLINE_WORDS_MAX_LENGTH = 16 * 1024

/** The option words go with (the one refusing just this request), unless only cancel answers. */
export function approvalDeclineOptionId(
  body: Pick<AgentJournalApprovalItem, 'options' | 'subject'>
): string | null {
  return isNewerApprovalSubject(body.subject)
    ? null
    : (body.options.find((option) => option.intent === 'reject_once')?.id ?? null)
}

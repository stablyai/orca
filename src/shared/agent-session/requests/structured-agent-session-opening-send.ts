// Hold subsequent sends while one opens a turn; clients draw held sends after live work.

import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../journal/agent-session-journal-turn-scope'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'

/** Minimal fold shape lets the host read without rendering a snapshot. */
export type StructuredAgentSessionOpeningSendItem = {
  itemId: string
  sequence: number
  body: AgentJournalItemBody
  turnScope?: AgentJournalTurnScope
  agentId?: string
}

/** Newest still-opening send’s item, or null; clients treat it as live while the turn opens. */
export function structuredAgentSessionOpeningSendItemId(
  submissions: readonly Pick<
    AgentJournalSubmission,
    'clientMessageId' | 'dispatchState' | 'handedOverAt' | 'fence'
  >[],
  visitItems: (visit: (item: StructuredAgentSessionOpeningSendItem) => void) => void,
  fence?: number
): string | null {
  const opening = new Set(
    submissions.flatMap((submission) =>
      submission.dispatchState === 'pending' &&
      submission.handedOverAt !== undefined &&
      (fence === undefined || submission.fence === fence)
        ? [agentJournalSubmissionKey(submission.clientMessageId)]
        : []
    )
  )
  if (opening.size === 0) {
    return null
  }
  const newest: { handover: string | null; handoverAt: number; settledAt: number } = {
    handover: null,
    handoverAt: -1,
    settledAt: -1
  }
  visitItems((item) => {
    if (
      opening.has(item.itemId) &&
      item.turnScope?.kind === 'thread' &&
      item.sequence > newest.handoverAt
    ) {
      newest.handover = item.itemId
      newest.handoverAt = item.sequence
    }
    if (readAgentJournalTurn(item.body) && isRootAgentJournalItem(item)) {
      newest.settledAt = Math.max(newest.settledAt, item.sequence)
    }
  })
  return newest.handoverAt > newest.settledAt ? newest.handover : null
}

export function structuredAgentSessionOpeningSendIn(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): string | null {
  return structuredAgentSessionOpeningSendItemId(submissions, (visit) => {
    for (const item of items) {
      visit(item)
    }
  })
}

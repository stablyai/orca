import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentTurnAnchors } from '../native-chat/transcript/turns/native-chat-turn-membership'
import { botGroupOperationAdmitted } from './bot-group'

type GroupJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: AgentJournalSnapshot['submissions']
}

/** True when the loaded window starts mid-turn, so a turn's opening prompt and submission sit off-page. */
function botGroupWindowSplitsTurn(snapshot: GroupJournal): boolean {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const userItemIds = new Set<string>()
  const selfResumed = new Set<string>()
  const seenTurns = new Set<string>()
  for (const item of snapshot.items) {
    if (item.body.kind === 'message' && item.body.role === 'user') {
      userItemIds.add(item.itemId)
    }
    if (item.body.kind === 'turn') {
      seenTurns.add(item.itemId)
      if (readAgentJournalTurn(item.body)?.userItemId === item.itemId) {
        selfResumed.add(item.itemId)
      }
    } else if (item.turnScope?.kind === 'turn') {
      seenTurns.add(item.turnScope.turnItemId)
    }
  }
  for (const turnId of seenTurns) {
    if (selfResumed.has(turnId)) {
      continue
    }
    const anchor = anchors.get(turnId)
    if (!anchor || anchor === turnId || !userItemIds.has(anchor)) {
      return true
    }
  }
  return false
}

/** Whether a missing group turn may live in older history (admitted, older than the window, or split). */
export function botGroupOperationNeedsOlderHistory(
  snapshot: GroupJournal,
  operationId: string,
  options: { isQueued?: boolean; createdAt?: number } = {}
): boolean {
  if (botGroupOperationAdmitted(snapshot, operationId)) {
    return true
  }
  const hasSubmission = snapshot.submissions.some(
    (submission) =>
      submission.clientMessageId === operationId || submission.queuedMessageId === operationId
  )
  if (hasSubmission || options.isQueued || options.createdAt === undefined) {
    return false
  }
  const oldestLoadedObservedAt = snapshot.items[0]?.observedAt
  if (oldestLoadedObservedAt !== undefined && options.createdAt <= oldestLoadedObservedAt) {
    return true
  }
  return botGroupWindowSplitsTurn(snapshot)
}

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

export const BOT_GROUP_MAX_FALLBACK_OLDER_PAGES = 2

/** Why missing group turns need an older history page: admitted on the page, or bounded fallback. */
export function botGroupMissingHistoryReason(
  snapshot: GroupJournal,
  missingOperationIds: readonly string[],
  options: {
    isQueued: (operationId: string) => boolean
    operationCreatedAt?: ReadonlyMap<string, number>
  }
): 'admitted' | 'fallback' | null {
  if (missingOperationIds.length === 0) {
    return null
  }
  if (missingOperationIds.some((id) => botGroupOperationAdmitted(snapshot, id))) {
    return 'admitted'
  }
  const submissionIds = new Set<string>()
  for (const submission of snapshot.submissions) {
    submissionIds.add(submission.clientMessageId)
    if (submission.queuedMessageId) {
      submissionIds.add(submission.queuedMessageId)
    }
  }
  const oldestLoadedObservedAt = snapshot.items[0]?.observedAt
  let hasFallbackCandidate = false
  for (const id of missingOperationIds) {
    const createdAt = options.operationCreatedAt?.get(id)
    if (createdAt === undefined || submissionIds.has(id) || options.isQueued(id)) {
      continue
    }
    if (oldestLoadedObservedAt !== undefined && createdAt <= oldestLoadedObservedAt) {
      return 'fallback'
    }
    hasFallbackCandidate = true
  }
  return hasFallbackCandidate && botGroupWindowSplitsTurn(snapshot) ? 'fallback' : null
}

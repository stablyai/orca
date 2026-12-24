import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { codexNonMessageIdentity } from '../../../agent-session/journal/codex-non-message-identity'
import {
  CODEX_AUTO_APPROVAL_NOTICE,
  isLegacyCodexAutoApproval,
  readCodexAutoApprovalFrame,
  type CodexAutoApprovalDetails
} from '../../../agent-session/requests/approvals/codex-auto-review-approval'
import { CODEX_AUTO_REVIEW_COMPLETED_FRAME } from '../../../agent-session/requests/approvals/codex-auto-review-denial'
import { withNativeChatCodexApprovals } from '../../tools/native-chat-codex-approvals'
import { isToolCallBlock, type NativeChatMessage } from '../../native-chat-types'

type ProjectedApproval = { turnId: string; targetItemId: string; details: CodexAutoApprovalDetails }

const readApprovals = new WeakMap<AgentJournalRenderItem, readonly ProjectedApproval[]>()
const decoratedRows = new WeakMap<
  NativeChatMessage,
  { approvals: readonly CodexAutoApprovalDetails[]; row: NativeChatMessage }
>()

function approvalsOf(item: AgentJournalRenderItem): readonly ProjectedApproval[] {
  const body = item.body
  if (body.kind !== 'status' || item.turnScope?.kind !== 'turn') {
    return []
  }
  const saved = readApprovals.get(item)
  if (saved) {
    return saved
  }
  const review = readCodexAutoApprovalFrame(body.providerFrame)
  const approvals: ProjectedApproval[] = []
  if (review) {
    const { threadId, turnId, targetItemId, ...details } = review
    for (const historyImport of [undefined, true as const]) {
      approvals.push({
        turnId: item.turnScope.turnItemId,
        targetItemId: agentJournalItemKey(
          codexNonMessageIdentity(threadId, turnId, targetItemId, historyImport)
        ),
        details
      })
    }
  }
  readApprovals.set(item, approvals)
  return approvals
}

export function isSuccessfulCodexReviewCompletion(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'status' &&
    item.body.text === CODEX_AUTO_APPROVAL_NOTICE &&
    item.body.providerFrame?.provider === 'codex' &&
    item.body.providerFrame.kind === CODEX_AUTO_REVIEW_COMPLETED_FRAME
  )
}

export function isSuccessfulCodexReviewNotice(item: AgentJournalRenderItem): boolean {
  const body = item.body
  return (
    body.kind === 'status' &&
    (isLegacyCodexAutoApproval(body.providerFrame, body.text) ||
      isSuccessfulCodexReviewCompletion(item))
  )
}

/** The same provider item id can be reused in another turn. Attach only within the recorded turn. */
export function createCodexApprovalProjection(items: readonly AgentJournalRenderItem[]) {
  const byTurn = new Map<string, Map<string, Map<string, CodexAutoApprovalDetails>>>()
  for (const item of items) {
    if (!isSuccessfulCodexReviewCompletion(item)) {
      continue
    }
    for (const { turnId, targetItemId, details } of approvalsOf(item)) {
      let targets = byTurn.get(turnId)
      if (!targets) {
        targets = new Map()
        byTurn.set(turnId, targets)
      }
      let reviews = targets.get(targetItemId)
      if (!reviews) {
        reviews = new Map()
        targets.set(targetItemId, reviews)
      }
      reviews.set(details.reviewId, details)
    }
  }

  if (!byTurn.size) {
    return undefined
  }
  return (
    item: AgentJournalRenderItem,
    message: NativeChatMessage | null
  ): NativeChatMessage | null => {
    if (!message || item.body.kind !== 'tool-call' || item.turnScope?.kind !== 'turn') {
      return message
    }
    const reviews = byTurn.get(item.turnScope.turnItemId)?.get(item.itemId)
    if (!reviews) {
      return message
    }
    const previous = decoratedRows.get(message)
    const approvals = [...reviews.values()]
    if (
      previous?.approvals.length === approvals.length &&
      approvals.every((review, index) => previous.approvals[index] === review)
    ) {
      return previous.row
    }
    const row = {
      ...message,
      blocks: message.blocks.map((block) =>
        isToolCallBlock(block) ? withNativeChatCodexApprovals(block, approvals) : block
      )
    }
    decoratedRows.set(message, { approvals, row })
    return row
  }
}

/** Use the indexed review without disturbing a tool's ordinary rendering or its row identity. */
export function withCodexApproval(
  project: ReturnType<typeof createCodexApprovalProjection>,
  item: AgentJournalRenderItem,
  message: NativeChatMessage | null
): NativeChatMessage | null {
  return project ? project(item, message) : message
}

import type { CodexAutoApprovalDetails } from '../../agent-session/requests/approvals/codex-auto-review-approval'
import type { CopyTranslate } from '../../i18n/english-translate'

import type { NativeChatToolCallBlock } from '../native-chat-types'

const reviewsByCall = new WeakMap<NativeChatToolCallBlock, readonly CodexAutoApprovalDetails[]>()

/** Transcript-only details stay out of the journal's message-block schema. */
export function withNativeChatCodexApprovals(
  call: NativeChatToolCallBlock,
  approvals: readonly CodexAutoApprovalDetails[]
): NativeChatToolCallBlock {
  const block = { ...call }
  reviewsByCall.set(block, approvals)
  return block
}

export function nativeChatCodexApprovals(call: NativeChatToolCallBlock | undefined) {
  return call && reviewsByCall.get(call)
}

export function nativeChatCodexApprovalCount(t: CopyTranslate, count: number): string {
  return t('components.native-chat.tool.autoApprovedCount', '{{count}} auto-approved', { count })
}

export function nativeChatCodexApprovalLabel(t: CopyTranslate): string {
  return t('components.native-chat.tool.autoApproved', 'Auto-approved by Codex')
}

export function nativeChatCodexApprovalDetails(
  t: CopyTranslate,
  review: CodexAutoApprovalDetails
): string {
  const risk = review.riskLevel
    ? t('components.native-chat.tool.autoApprovalRisk', 'Risk level {{value}}', {
        value: review.riskLevel
      })
    : null
  const authorization = review.userAuthorization
    ? t('components.native-chat.tool.autoApprovalAuthorization', 'User authorization {{value}}', {
        value: review.userAuthorization
      })
    : null
  return [risk, authorization, review.rationale].filter(Boolean).join(' · ')
}

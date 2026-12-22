import * as z from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'

export const APPROVAL_AUTO_REVIEW_LIMITS = {
  decision: 128,
  mode: 128,
  triggerType: 256,
  triggerDetail: 2048
} as const

export const ApprovalAutoReviewSchema = lazyZodSchema(() =>
  z.object({
    provider: z.literal('antigravity'),
    result: z
      .object({
        decision: z.string().min(1).max(APPROVAL_AUTO_REVIEW_LIMITS.decision),
        mode: z.string().min(1).max(APPROVAL_AUTO_REVIEW_LIMITS.mode),
        trigger: z
          .object({
            type: z.string().min(1).max(APPROVAL_AUTO_REVIEW_LIMITS.triggerType),
            detail: z.string().max(APPROVAL_AUTO_REVIEW_LIMITS.triggerDetail).optional()
          })
          .optional()
      })
      .nullable()
  })
)
export type ApprovalAutoReview = z.infer<typeof ApprovalAutoReviewSchema>

export function approvalAutoReviewText(
  review: ApprovalAutoReview,
  t: CopyTranslate = englishTranslate
): string {
  if (!review.result) {
    return t(
      'nativeChat.approval.antigravityAutoReviewUnavailable',
      'Antigravity automatic review result and escalation reason are unavailable.'
    )
  }
  const { decision, mode, trigger } = review.result
  return [
    t(
      'nativeChat.approval.antigravityAutoReviewSummary',
      'Antigravity automatic review: {{decision}} ({{mode}}).',
      { decision, mode }
    ),
    trigger ? `${trigger.type}${trigger.detail ? `: ${trigger.detail}` : ''}` : undefined
  ]
    .filter(Boolean)
    .join('\n')
}

export function approvalDecisionReason(
  approval: { decisionReason?: string; automaticReview?: ApprovalAutoReview },
  t: CopyTranslate
): string | undefined {
  return approval.automaticReview
    ? approvalAutoReviewText(approval.automaticReview, t)
    : approval.decisionReason
}

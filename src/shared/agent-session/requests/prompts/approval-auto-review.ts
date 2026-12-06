import { z } from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'

export const ApprovalAutoReviewSchema = lazyZodSchema(() =>
  z.object({
    provider: z.literal('antigravity'),
    result: z
      .object({
        decision: z.string().min(1).max(128),
        mode: z.string().min(1).max(128),
        trigger: z
          .object({
            type: z.string().min(1).max(256),
            detail: z.string().max(2048).optional()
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
      'Antigravity did not report an automatic review result or escalation reason.'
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

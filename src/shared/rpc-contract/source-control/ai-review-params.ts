import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AiReviewOriginSchema, AiReviewRangeSchema } from '../../ai-review/ai-review-schema'
import { WorktreeSelector } from './git-core-params'

function reviewerId(): z.ZodString {
  return z.string().min(1).max(80)
}

export const AiReviewRunParams = lazyZodSchema(() =>
  WorktreeSelector.extend({
    range: AiReviewRangeSchema,
    reviewers: z.array(reviewerId()).min(1).max(8),
    promptTemplate: z.string().max(20_000).optional(),
    origin: AiReviewOriginSchema.optional(),
    supersede: z.boolean().optional(),
    skipIfSameDiff: z.boolean().optional()
  })
)

export const AiReviewStatusParams = lazyZodSchema(() =>
  WorktreeSelector.extend({
    /** A run the caller is following; unknown to this host (e.g. after a restart) reads as interrupted. */
    runId: z.string().min(1).max(80).optional()
  })
)

export const AiReviewCancelParams = lazyZodSchema(() =>
  WorktreeSelector.extend({ runId: z.string().min(1).max(80) })
)

export const AiReviewFindingsParams = lazyZodSchema(() =>
  WorktreeSelector.extend({
    runId: z.string().min(1).max(80).optional(),
    reviewerId: reviewerId().optional(),
    origin: AiReviewOriginSchema.optional(),
    /** Findings already sent to an agent are left out unless asked for. */
    includeSent: z.boolean().optional()
  })
)

import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AI_REVIEW_HAND_OVER_REVIEWER_LIMIT, AI_REVIEW_SEVERITIES } from './ai-review-types'

function severity() {
  return z.enum(AI_REVIEW_SEVERITIES)
}

export const AiReviewNoteTagSchema = lazyZodSchema(() =>
  z.object({
    runId: z.string().min(1),
    reviewerId: z.string().min(1),
    reviewerLabel: z.string(),
    severity: severity(),
    title: z.string(),
    origin: z.string().max(64).optional(),
    kind: z.literal('snapshot').optional(),
    ownSeverity: severity().optional(),
    also: z
      .array(
        z.object({
          reviewerId: z.string().min(1),
          reviewerLabel: z.string(),
          severity: severity(),
          title: z.string(),
          body: z.string(),
          runId: z.string().min(1).optional(),
          origin: z.string().max(64).optional(),
          startLine: z.number().int().nonnegative().optional(),
          lineNumber: z.number().int().nonnegative().optional()
        })
      )
      .optional(),
    handOver: z
      .object({
        root: z.string().min(1),
        from: z.string().min(1),
        count: z.number().int().positive(),
        reviewerIds: z.array(z.string().min(1)).max(AI_REVIEW_HAND_OVER_REVIEWER_LIMIT)
      })
      .optional()
  })
)

// Passed as one argv token to git and reviewer CLIs: no whitespace, never an option.
function refToken(): z.ZodString {
  return z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\s\0-][^\s\0]*$/)
}

export const AiReviewRangeSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('uncommitted') }),
    z.object({
      kind: z.literal('branch'),
      baseRef: refToken()
    }),
    z.object({
      kind: z.literal('snapshot'),
      treeish: z.string().regex(/^[0-9a-f]{7,64}$/),
      base: refToken().optional()
    })
  ])
)

export const AiReviewCustomReviewerSchema = lazyZodSchema(() =>
  z.object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]*$/),
    label: z.string().min(1).max(64),
    command: z.string().min(1).max(4_000)
  })
)

export const AiReviewOriginSchema = lazyZodSchema(() =>
  z
    .string()
    .max(64)
    .regex(/^[a-z0-9][a-z0-9:._-]*$/i)
)

// A state a newer host adds reads as finished rather than dropping the frame.
export const AiReviewRunStatusSchema = lazyZodSchema(() =>
  z.object({
    runId: z.string(),
    worktreeId: z.string(),
    range: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('uncommitted') }),
      z.object({ kind: z.literal('branch'), baseRef: z.string() }),
      z.object({ kind: z.literal('snapshot'), treeish: z.string(), base: z.string().optional() })
    ]),
    state: z.enum(['running', 'done', 'interrupted']).catch('done'),
    origin: z.string().optional(),
    diffHash: z.string().optional(),
    startedAt: z.number(),
    finishedAt: z.number().optional(),
    reviewers: z.array(
      z.object({
        reviewerId: z.string(),
        label: z.string(),
        state: z.enum(['queued', 'running', 'done', 'failed', 'canceled']).catch('done'),
        error: z.string().optional(),
        findingCount: z.number().optional(),
        generalNote: z.boolean().optional(),
        startedAt: z.number().optional(),
        finishedAt: z.number().optional()
      })
    )
  })
)

import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { ReviewedCommit } from './diff-comment-types'

export const MobileDiffReviewSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    updatedAt: z.number().finite().optional(),
    completedAt: z.number().finite().optional(),
    files: z.record(
      z.string(),
      z.object({
        key: z.string(),
        filePath: z.string(),
        oldPath: z.string().optional(),
        scope: z.enum(['unstaged', 'staged', 'branch']),
        lastOpenedAt: z.number().finite().optional(),
        lastSeenDiffIdentity: z.string().optional(),
        reviewedAt: z.number().finite().optional(),
        reviewDiffIdentity: z.string().optional()
      })
    )
  })
)

const ReviewedCommitSchema = lazyZodSchema(() => {
  const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i)
  return z.object({ commitOid: oid, parentOid: oid.nullable() })
})

export function parseReviewedCommit(value: unknown): ReviewedCommit | undefined {
  const parsed = ReviewedCommitSchema.safeParse(value)
  if (!parsed.success) {
    return undefined
  }
  return {
    commitOid: parsed.data.commitOid.toLowerCase(),
    parentOid: parsed.data.parentOid?.toLowerCase() ?? null
  }
}

export const DiffCommentSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    worktreeId: z.string(),
    filePath: z.string(),
    source: z.enum(['diff', 'markdown']).optional(),
    selectedText: z.string().optional(),
    startLine: z.number().int().positive().optional(),
    // 0 is a whole-file note (the phone's File Note; formatDiffComment prints "Scope: file").
    lineNumber: z.number().int().nonnegative(),
    countsFileLines: z.boolean().optional(),
    body: z.string(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite().optional(),
    sentAt: z.number().finite().optional(),
    scope: z.enum(['unstaged', 'staged', 'branch']).optional(),
    oldPath: z.string().optional(),
    diffIdentity: z.string().optional(),
    reviewedCommit: ReviewedCommitSchema.optional(),
    unstagedDiffContentId: z.string().optional(),
    side: z.literal('modified')
  })
)

export const DiffCommentDeliverySnapshotSchema = lazyZodSchema(() =>
  DiffCommentSchema.pick({
    id: true,
    body: true,
    filePath: true,
    lineNumber: true,
    startLine: true,
    selectedText: true,
    source: true,
    updatedAt: true,
    reviewedCommit: true
  })
)

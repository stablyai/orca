import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AiReviewNoteTagSchema } from '../ai-review/ai-review-schema'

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
    aiReview: AiReviewNoteTagSchema.optional(),
    unstagedDiffContentId: z.string().optional(),
    side: z.literal('modified')
  })
)

export const DiffCommentDeliverySnapshotSchema = lazyZodSchema(() =>
  DiffCommentSchema.pick({
    aiReview: true,
    id: true,
    body: true,
    filePath: true,
    lineNumber: true,
    startLine: true,
    selectedText: true,
    source: true,
    updatedAt: true
  })
)

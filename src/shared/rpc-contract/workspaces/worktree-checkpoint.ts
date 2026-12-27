import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
export const MAX_CHECKPOINT_BYTES = 64 * 1024
const text = (max = 4096) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim().length > 0, 'Expected nonblank text')
const list = <T extends z.ZodType>(item: T) => z.array(item).max(64).default([])
export const CheckpointCard = lazyZodSchema(() =>
  z
    .strictObject({
      schemaVersion: z.literal(1),
      goal: text(512),
      status: z.enum(['in_progress', 'blocked', 'awaiting_acceptance', 'done']),
      keyFiles: list(z.strictObject({ path: text(), purpose: text() })),
      decisions: list(z.strictObject({ decision: text(), evidence: text() })),
      rejected: list(z.strictObject({ option: text(), reason: text() })),
      nextSteps: list(z.strictObject({ owner: text(), action: text(), doneWhen: text() })),
      acceptance: list(text()),
      lastVerification: z
        .strictObject({
          at: z.iso.datetime({ offset: true }),
          method: text(),
          result: text(),
          evidencePaths: list(text()),
          hashes: list(text())
        })
        .optional()
    })
    .refine(
      (card) => new TextEncoder().encode(JSON.stringify(card)).length <= MAX_CHECKPOINT_BYTES,
      'Checkpoint exceeds 64 KiB after encoding'
    )
)
export const WorktreeCheckpointGet = lazyZodSchema(() => {
  const version = z.int().positive().optional()
  return z.union([
    z.strictObject({ worktree: text(), version }),
    z.strictObject({ series: text(), version })
  ])
})
export const WorktreeCheckpointSet = lazyZodSchema(() => {
  const base = { worktree: text(), ifRevision: text(8192) }
  return z.union([
    z.strictObject({ ...base, card: CheckpointCard }),
    z.strictObject({ ...base, fromVersion: z.int().positive() })
  ])
})
export const WorktreeCheckpointHistory = lazyZodSchema(() => {
  const page = { limit: z.int().min(1).max(100).optional(), before: z.int().positive().optional() }
  return z.union([
    z.strictObject({ ...page, worktree: text() }),
    z.strictObject({ ...page, series: text() }),
    z.strictObject({
      ...page,
      all: z.literal(true),
      before: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional()
    })
  ])
})
export type CheckpointCard = z.output<typeof CheckpointCard>
export type CheckpointWrite = z.output<typeof WorktreeCheckpointSet>
export type CheckpointSummary = Pick<CheckpointCard, 'goal' | 'status'> & {
  series: string
  workspace: string
  host: string
  version: number
  supersedes: number | null
  restoredFrom: number | null
  updatedAt: string
  updatedBy: string
}
export type CheckpointHead = { series: string; headVersion: number; headRevision: string }
export type CheckpointRead = CheckpointHead & {
  checkpoint: (CheckpointSummary & CheckpointCard) | null
}
export type CheckpointReceipt = CheckpointHead & {
  checkpoint: CheckpointSummary
  retention: string
}
export type CheckpointHistory = { entries: CheckpointSummary[]; nextBefore: number | string | null }

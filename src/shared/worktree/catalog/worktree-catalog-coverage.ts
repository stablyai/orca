import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WORKTREE_COVERAGE_MAX_ENTRIES = 200
export const WORKTREE_COVERAGE_MAX_KEY_BYTES = 512
export const WORKTREE_COVERAGE_MAX_BYTES = 64 * 1024

const UNKNOWN_OUTCOMES = [
  'failed',
  'rejected',
  'timed-out-cached',
  'unobserved',
  'omitted'
] as const
export type WorktreeCoverageUnknown = (typeof UNKNOWN_OUTCOMES)[number]
export type WorktreeInventoryOutcome = 'current' | 'last-stored' | WorktreeCoverageUnknown

export const worktreeCatalogCoverageSchema = lazyZodSchema(() => {
  const key = z.string().min(1).max(WORKTREE_COVERAGE_MAX_KEY_BYTES)
  const label = z.string().max(WORKTREE_COVERAGE_MAX_KEY_BYTES)
  return z.strictObject({
    current: z.array(key).max(WORKTREE_COVERAGE_MAX_ENTRIES),
    lastStored: z.array(key).max(WORKTREE_COVERAGE_MAX_ENTRIES),
    unknown: z.array(z.tuple([key, z.enum(UNKNOWN_OUTCOMES)])).max(WORKTREE_COVERAGE_MAX_ENTRIES),
    registrations: z
      .array(z.tuple([key, label, key.nullable(), label]))
      .max(WORKTREE_COVERAGE_MAX_ENTRIES),
    overflow: z.boolean()
  })
})

export type WorktreeCatalogCoverage = z.output<typeof worktreeCatalogCoverageSchema>

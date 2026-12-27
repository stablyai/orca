import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { QuotaPoolIdSchema } from '../../bots/core/bot-worker-fallback'
import { WorkerTaskCheckpointInputSchema } from '../../orchestration/workers/worker-quota-recovery'

export const WorkerCheckpointRecordParams = lazyZodSchema(() => WorkerTaskCheckpointInputSchema)

export const WorkerCheckpointReadParams = lazyZodSchema(() =>
  z
    .object({
      task: z.string().min(1).max(128).optional(),
      worktree: z.string().min(1).max(256).optional()
    })
    .refine(
      (value) => value.task !== undefined || value.worktree !== undefined,
      'Pass task or worktree to read a worker checkpoint.'
    )
)

export const WorkerQuotaPoolsListParams = lazyZodSchema(() =>
  z.object({
    scopeId: z.string().min(1).max(128),
    task: z.string().min(1).max(128).optional()
  })
)

export const WorkerQuotaPoolReactivateParams = lazyZodSchema(() =>
  z.object({
    scopeId: z.string().min(1).max(128),
    poolId: QuotaPoolIdSchema
  })
)

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WorkspaceCleanupDismissal = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string(),
    dismissedAt: z.number().finite(),
    fingerprint: z.string(),
    classifierVersion: z.number().finite(),
    executionHostId: z.string().min(1).optional()
  })
)

export const WorkspaceCleanup = lazyZodSchema(() =>
  z.object({
    // Why no `browse`: older clients still send saved filters; the object schema drops them.
    dismissals: z.record(z.string(), WorkspaceCleanupDismissal)
  })
)

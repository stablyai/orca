import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AiVaultSessionIndexCheckpointSchema = lazyZodSchema(() =>
  z.object({
    project: z.object({ hostId: z.string().min(1), projectId: z.string().min(1) }),
    hostIndex: z.number().int().nonnegative(),
    projectIndex: z.number().int().nonnegative(),
    fingerprint: z.string().min(1).max(128)
  })
)

export type AiVaultSessionIndexCheckpoint = z.infer<typeof AiVaultSessionIndexCheckpointSchema>

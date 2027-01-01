import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const HeavyCommandPolicyParams = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      maxConcurrent: z.number().int().min(1).max(8),
      minimumAvailableMemoryBytes: z
        .number()
        .int()
        .min(0)
        .max(1024 ** 4),
      minimumFreeDiskBytes: z
        .number()
        .int()
        .min(0)
        .max(1024 ** 5),
      workerLimit: z.number().int().min(1).max(8),
      nodeHeapMiB: z.number().int().min(256).max(65536),
      revision: z.string().regex(/^\d{1,16}$/)
    })
    .strict()
)

export const HeavyCommandControlParams = lazyZodSchema(() =>
  z
    .object({
      id: z.string().uuid(),
      action: z.enum(['bypass', 'cancel'])
    })
    .strict()
)

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ComputerPermissionsStatusParams = lazyZodSchema(() => z.object({}))

export const ComputerCapabilitiesParams = lazyZodSchema(() => z.object({}))

export const ComputerLivePreviewParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1).max(512),
      frame: z.boolean().optional(),
      scope: z.enum(['window', 'display']).optional()
    })
    .strict()
)

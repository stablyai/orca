import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ProviderRemoteControlParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      choice: z.enum(['on', 'off']).optional()
    })
    .strict()
)

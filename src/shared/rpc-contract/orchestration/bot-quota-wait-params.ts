import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const BotQuotaWaitParams = lazyZodSchema(() =>
  z.union([
    z.strictObject({ bot: z.string().min(1).max(256), prompt: z.string().trim().min(1).max(8192) }),
    z.strictObject({ resume: z.uuid() })
  ])
)

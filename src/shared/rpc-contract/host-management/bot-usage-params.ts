import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const BotUsageParams = lazyZodSchema(() =>
  z.object({ range: z.enum(['7d', '30d', '90d']) }).strict()
)

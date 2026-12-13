import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotWakeUsageRange = lazyZodSchema(() =>
  z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]) })
)

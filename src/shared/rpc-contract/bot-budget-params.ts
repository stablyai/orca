import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotBudgetRead = lazyZodSchema(() => z.object({ botId: z.string().min(1).max(256) }))
export const BotBudgetSet = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).max(256),
    enabled: z.boolean(),
    limitUsd: z.string().min(1).max(32),
    timezone: z.string().min(1).max(128),
    expectedRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1)
  })
)

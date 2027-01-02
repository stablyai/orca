import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotA2aTarget = lazyZodSchema(() => z.object({ botId: z.string().min(1).max(128) }))
export const BotA2aPublish = lazyZodSchema(() =>
  BotA2aTarget.extend({
    baseUrl: z.string().max(2048),
    description: z.string().trim().min(1).max(1000)
  })
)
export const BotA2aClient = lazyZodSchema(() =>
  BotA2aTarget.extend({ name: z.string().trim().min(1).max(80) })
)
export const BotA2aRevoke = lazyZodSchema(() =>
  BotA2aTarget.extend({ clientId: z.string().min(1).max(128) })
)

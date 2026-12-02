import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotDingTalkStatus = lazyZodSchema(() => z.strictObject({ botId: z.string().min(1) }))

export const BotDingTalkAccess = lazyZodSchema(() =>
  BotDingTalkStatus.extend({ enabled: z.boolean() })
)

export const BotDingTalkCalendars = lazyZodSchema(() =>
  z.strictObject({ botToken: z.string().min(1), callerSessionId: z.string().min(1) })
)

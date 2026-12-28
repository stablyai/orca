import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { LarkOwnerDmSelectionSchema } from '../connector-bot-lark-contract'

export const BotLarkOwnerDm = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).max(256),
    appId: z.string().min(1).max(256),
    selection: LarkOwnerDmSelectionSchema.optional(),
    confirmRecovery: z.string().min(1).max(128).optional()
  })
)

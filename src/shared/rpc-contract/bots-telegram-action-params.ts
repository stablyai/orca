// `bots.telegram.post|find`: a bot writing to its owner, or a person its owner allowed, in Telegram.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotTelegramPost = lazyZodSchema(() =>
  z.object({
    // owner, @username, a name, a user id, or a ref; the host resolves it against whom the owner allowed.
    target: z.string().trim().min(1).max(256).optional(),
    text: z.string().min(1)
  })
)
export const BotTelegramFind = lazyZodSchema(() =>
  z.object({ query: z.string().trim().max(200).optional() })
)

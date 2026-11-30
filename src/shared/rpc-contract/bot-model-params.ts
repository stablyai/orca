import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString, requiredString } from './rpc-param-primitives'

const Choice = lazyZodSchema(() => z.string().min(1).max(512))

/** A bot's model and effort for its new chats, and each of its chats' own. */
export const BotModelRead = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id') })
)

/** The bot run's token and chat a write came from, so a bot's own run changes only its own bot. */
const BotModelCaller = lazyZodSchema(() =>
  z.object({ botToken: OptionalString, callerSessionId: OptionalString })
)

/** `defaults` moves only what new chats and background runs start on; `home` the Home Chat too;
 *  `all-chats` every conversation of the bot's own agent in its home, closed ones included. */
export const BotModelSet = lazyZodSchema(() =>
  BotModelCaller.extend({
    botId: requiredString('Missing bot id'),
    model: Choice,
    effort: Choice.optional(),
    scope: z.enum(['defaults', 'home', 'all-chats']),
    dryRun: OptionalBoolean,
    /** The id its receipt is kept under, chosen by the caller so it holds it even if the call is cut off. */
    receiptId: z.uuid().optional()
  })
)

/** Puts back what the set this host kept as `receiptId` changed, where nothing changed it since. */
export const BotModelRestore = lazyZodSchema(() =>
  BotModelCaller.extend({
    receiptId: requiredString('Missing receipt id'),
    dryRun: OptionalBoolean
  })
)

export type BotModelSetParams = z.infer<typeof BotModelSet>
export type BotModelRestoreParams = z.infer<typeof BotModelRestore>

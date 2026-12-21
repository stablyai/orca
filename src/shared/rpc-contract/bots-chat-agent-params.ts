import * as z from 'zod'
import { BOT_AGENTS } from '../bot-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString, requiredString } from './rpc-param-primitives'

/** Switch an existing bot chat's agent (and optional model/effort/options) immediately when idle. */
export const BotChatSetAgent = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    /** The bot by id or name, resolved by the host. */
    bot: OptionalString,
    callerSessionId: OptionalString,
    chatId: requiredString('Missing chat id'),
    agent: z.enum(BOT_AGENTS),
    model: OptionalString,
    effort: OptionalString,
    options: z.record(z.string().min(1).max(64), z.string().min(1).max(512)).optional()
  })
)

/** Propose changing a bot's default agent (for new chats) via an owner-confirmation card in chat. */
export const BotAgentSetOffer = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    bot: OptionalString,
    callerSessionId: requiredString("Run this from a bot's chat."),
    agent: z.enum(BOT_AGENTS),
    model: OptionalString,
    effort: OptionalString
  })
)

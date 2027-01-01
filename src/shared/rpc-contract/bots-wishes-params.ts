// Params of bots.wishes.*, for whoever decides a bot's wishes, and for the bot that asks.
import * as z from 'zod'
import { BOT_WISH_LIMITS } from '../bots/wishes/bot-wish'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString, requiredString } from './rpc-param-primitives'

export const BotWishesList = lazyZodSchema(() => z.object({ botId: requiredString('Missing bot') }))

export const BotWishesShow = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot'), id: requiredString('Missing request') })
)

export const BotWishesDecide = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot'),
    id: requiredString('Missing request'),
    /** `BotWishPage.mark` of the page the person saw. */
    mark: requiredString('Missing mark'),
    yes: z.boolean()
  })
)

export const BotWishesSay = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot'),
    id: requiredString('Missing request'),
    mark: requiredString('Missing mark'),
    /** Null: the bot is to combine today's text and the request. */
    words: z.string().trim().min(1).max(BOT_WISH_LIMITS.text).nullable()
  })
)

const oneLine = (max: number, name: string) =>
  z
    .string()
    .trim()
    .min(1, `Missing ${name}`)
    .max(max, `Shorten ${name} to ${max} characters`)
    .regex(/^[^\r\n]*$/, `Keep ${name} on one line`)

const lines = (name: string) =>
  z.string().max(BOT_WISH_LIMITS.text, `${name} is too long. Ask for the change in parts.`)

export const BotWishesAsk = lazyZodSchema(() =>
  z.object({
    file: z.enum(['soul', 'memory']),
    old: lines('--old'),
    next: lines('--new'),
    title: oneLine(BOT_WISH_LIMITS.title, '--title'),
    why: oneLine(BOT_WISH_LIMITS.why, '--why'),
    /** A new version of this request, which then needs a yes of its own. */
    requestId: OptionalString
  })
)

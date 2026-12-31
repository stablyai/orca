// Params of bots.wishes.*, for whoever decides a bot's wishes.
import * as z from 'zod'
import { BOT_ITEM_LIMITS } from '../bots/items/bot-items'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

export const BotWishesList = lazyZodSchema(() => z.object({ botId: requiredString('Missing bot') }))

export const BotWishesShow = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot'), id: requiredString('Missing request') })
)

const answer = () => ({
  botId: requiredString('Missing bot'),
  id: requiredString('Missing request'),
  /** `BotWishPage.mark` of the page the person saw. */
  mark: requiredString('Missing mark')
})

export const BotWishesDecide = lazyZodSchema(() => z.object({ ...answer(), yes: z.boolean() }))

export const BotWishesSay = lazyZodSchema(() =>
  z.object({
    ...answer(),
    /** Null: combine what stands there with what was asked for. */
    words: z.string().trim().min(1).max(BOT_ITEM_LIMITS.text).nullable()
  })
)

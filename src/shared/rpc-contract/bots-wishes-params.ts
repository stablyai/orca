// Params of bots.wishes.*, for whoever decides a bot's wishes.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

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

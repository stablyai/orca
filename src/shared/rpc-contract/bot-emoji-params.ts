import { z } from 'zod'
import {
  BOT_CUSTOM_EMOJI_MAX_BYTES,
  BotCustomEmojiNameSchema,
  BotCustomEmojiVersionSchema
} from '../bots/emoji/bot-custom-emoji'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

export const BotEmojiRemove = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id'), name: BotCustomEmojiNameSchema })
)

/** A small PNG, GIF, JPEG or WebP, base64, that `:name:` shows. */
export const BotEmojiSet = lazyZodSchema(() =>
  BotEmojiRemove.extend({
    image: z
      .string()
      .min(1)
      .max(Math.ceil(BOT_CUSTOM_EMOJI_MAX_BYTES / 3) * 4)
  })
)

export const BotEmojiRead = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id'), version: BotCustomEmojiVersionSchema })
)

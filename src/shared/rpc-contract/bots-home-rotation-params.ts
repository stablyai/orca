import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotHomeRotationPatch } from '../bots/bot-home-rotation'

export const BotHomeRotationSet = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    patch: BotHomeRotationPatch
  })
)

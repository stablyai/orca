import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BotItemAskSchema } from '../../bots/items/bot-item-ask'

export const AgentQuestionAddParams = lazyZodSchema(() =>
  z.object({ terminal: z.string().min(1), ask: BotItemAskSchema })
)

export const AgentQuestionsClearParams = lazyZodSchema(() =>
  z.object({ ids: z.array(z.string().min(1)).min(1) })
)

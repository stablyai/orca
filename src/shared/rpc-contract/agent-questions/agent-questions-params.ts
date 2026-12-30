import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BotItemAskSchema } from '../../bots/items/bot-item-ask'

/** Past this many a host drops its oldest question, so a looping agent can't grow the profile. */
export const AGENT_QUESTIONS_MAX = 50

export const AgentQuestionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    at: z.number(),
    paneKey: z.string().min(1),
    worktreeId: z.string().nullable(),
    agentType: z.string().optional(),
    ask: BotItemAskSchema
  })
)

export const AgentQuestionAddParams = lazyZodSchema(() =>
  z.object({ terminal: z.string().min(1), ask: BotItemAskSchema })
)

export const AgentQuestionsClearParams = lazyZodSchema(() =>
  z.object({ ids: z.array(z.string().min(1)).min(1) })
)

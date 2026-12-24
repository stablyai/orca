import * as z from 'zod'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { PromptSuggestionPredictorConfig } from './prompt-suggestion-predictor-config'

export const PromptSuggestionPredictorSchema: z.ZodType<PromptSuggestionPredictorConfig> =
  lazyZodSchema(() =>
    z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('auto') }),
      z.object({
        mode: z.literal('agent'),
        agentId: z.string().refine((value): value is TuiAgent => isTuiAgent(value)),
        model: z.string().min(1).max(160).optional()
      })
    ])
  )

export const PROMPT_SUGGESTIONS_HOST_SETTING_SCHEMA = {
  nativeChatPromptSuggestionsFallback: lazyZodSchema(() => z.boolean()),
  nativeChatPromptSuggestionPredictor: PromptSuggestionPredictorSchema
} as const

export const PROMPT_SUGGESTIONS_HOST_SETTING_FALLBACKS = {
  nativeChatPromptSuggestionsFallback: false,
  nativeChatPromptSuggestionPredictor: { mode: 'auto' as const }
} as const

import * as z from 'zod'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  PredictionPolicy,
  PromptSuggestionPredictorConfig
} from './prompt-suggestion-predictor-config'

export const PredictionPolicySchema: z.ZodType<PredictionPolicy> = lazyZodSchema(() =>
  z.object({
    currentAgent: z.boolean(),
    authorizedRoute: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
  })
)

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

import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import * as z from 'zod'

export const AGENT_SESSION_MODEL_ID_MAX_LENGTH = 256
export const AGENT_SESSION_EFFORT_MAX_LENGTH = 64

/** Freeze choices on acceptance; permission stays a launch setting. Strip unknown keys from free-form send/saved options. */
export const AgentSessionExecutionOptionsSchema = lazyZodSchema(() =>
  z.object({
    model: z.string().min(1).max(AGENT_SESSION_MODEL_ID_MAX_LENGTH).optional(),
    effort: z.string().min(1).max(AGENT_SESSION_EFFORT_MAX_LENGTH).optional(),
    personality: z.string().min(1).max(64).optional(),
    fastMode: z.enum(['true', 'false']).optional(),
    ultracode: z.enum(['true', 'false']).optional(),
    serviceTier: z.string().min(1).max(64).optional(),
    interactionMode: z.enum(['default', 'plan']).optional()
  })
)

export type AgentSessionExecutionOptions = z.infer<typeof AgentSessionExecutionOptionsSchema>

/** The one read of a message's `options` record, from a send or a saved row. */
export function readAgentSessionExecutionOptions(
  value: unknown
): AgentSessionExecutionOptions | null {
  const parsed = AgentSessionExecutionOptionsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** The options on the chat's model and effort, taken together: a stale effort may not fit the model. */
export function withChatModel(
  options: Readonly<Record<string, string>> | undefined,
  chat: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const { model: _model, effort: _effort, ultracode: _ultracode, ...rest } = options ?? {}
  return {
    ...rest,
    ...(chat?.model ? { model: chat.model } : {}),
    ...(chat?.effort ? { effort: chat.effort } : {}),
    ...(chat?.ultracode ? { ultracode: chat.ultracode } : {})
  }
}

/** Exact picker domain; personality remains host-captured. */
export const AgentSessionSelectionSchema = lazyZodSchema(() =>
  AgentSessionExecutionOptionsSchema.omit({
    personality: true
  }).strict()
)

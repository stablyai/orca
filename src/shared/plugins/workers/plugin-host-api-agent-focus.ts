import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { hasUnsafeProviderSessionIdChars } from '../../agent-session/lifecycle/agent-session-resume'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: focus a native chat session in Orca's window, optionally scrolling to a message. */

const pluginChatMessageIdSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((id) => id === id.trim() && !hasUnsafeProviderSessionIdChars(id), 'invalid message id')
)

const agentFocusParams = lazyZodSchema(() =>
  z.strictObject({
    /** The chat's Orca session ID (bare UUID or `orca_session_id:<id>`). */
    sessionId: pluginAgentSessionIdSchema,
    /** Optional message ID inside the chat transcript to scroll to and briefly highlight. */
    messageId: pluginChatMessageIdSchema.optional()
  })
)

const agentFocusResult = lazyZodSchema(() =>
  z.object({
    /** False when Orca's window did not move to the chat tab. */
    focused: z.boolean(),
    /** True when `messageId` was provided and the chat scrolled to and highlighted it; false when
     *  omitted, the message could not be reached, or `focused` is false. */
    scrolledToMessage: z.boolean()
  })
)

export const PLUGIN_AGENT_FOCUS_API = {
  'agent.focus': spec({
    summary:
      "Shows a native chat session's workspace and focuses its tab in Orca's window; desktop app only. When `messageId` is provided, scrolls to that message and briefly highlights it; if the message cannot be reached, the chat still focuses and `scrolledToMessage` is false.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentFocusParams,
    result: agentFocusResult
  })
}

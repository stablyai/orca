import { z } from 'zod'
import { isAgentSessionId } from '../../agent-session/identity/agent-session-id'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const id = lazyZodSchema(() => z.string().refine(isAgentSessionId))
export const PLUGIN_CONVERSATION_ACTIVITY_API = {
  'agent.listConversationActivity': spec({
    summary:
      'Reads native unread and message activity for up to 32 known local Orca conversation IDs. Unknown values are null. No conversation content, titles, or read-state changes.',
    since: 11,
    scope: 'any-workspace',
    capability: 'conversation:activity',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({ sessionIds: z.array(id).min(1).max(32) })),
    result: lazyZodSchema(() =>
      z.object({
        conversations: z
          .array(
            z.object({
              sessionId: id,
              createdAt: z.number().int().nonnegative().nullable(),
              lastMessageAt: z.number().int().nonnegative().nullable(),
              unread: z.boolean().nullable(),
              latestReplyRevision: z.string().nullable()
            })
          )
          .max(32)
      })
    )
  })
}

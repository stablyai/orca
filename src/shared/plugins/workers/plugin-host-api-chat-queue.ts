import { z } from 'zod'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

export const PLUGIN_QUEUE_LIST_LIMIT = 50
export const PLUGIN_QUEUE_TEXT_LIMIT = 2048

export const pluginQueueAddress = lazyZodSchema(() =>
  z.strictObject({
    orcaSessionId: z.string().refine(isOrcaSessionId, 'expected a native Orca session id')
  })
)

const queueListResult = lazyZodSchema(() =>
  z.object({
    messages: z
      .array(
        z.object({
          messageId: z.string().min(1).max(1024),
          text: z.string().max(PLUGIN_QUEUE_TEXT_LIMIT),
          enqueuedAt: z.number().int().nonnegative().nullable(),
          textTruncated: z.boolean()
        })
      )
      .max(PLUGIN_QUEUE_LIST_LIMIT),
    totalCount: z.number().int().nonnegative(),
    truncated: z.boolean()
  })
)

export const PLUGIN_CHAT_QUEUE_API = {
  'chat.queue.list': spec({
    summary:
      'Your waiting messages in an open native chat on this host, in send order. Pass the bare `orcaSessionId` from `agents.list({ includeQueueIds: true })` or `orca agent list`. Returns the first 50 messages and the full `totalCount`. `truncated` marks a partial list. Each text has at most 2048 UTF-16 code units, with `textTruncated` set if shortened. `enqueuedAt` is Unix time in milliseconds or null for older messages. Excludes bot chats, automated prompts, agent mail and attachments.',
    since: 11,
    scope: 'any-workspace',
    capability: 'queue:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: pluginQueueAddress,
    result: queueListResult
  })
}

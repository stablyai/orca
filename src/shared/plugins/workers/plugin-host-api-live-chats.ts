import { z } from 'zod'
import { AGENT_STATUS_STATES } from '../../agent-status/contracts/agent-status-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

export const PLUGIN_LIVE_CHAT_LIMIT = 200

export const pluginLiveChatRow = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1).max(512),
    title: z.string().max(512).nullable(),
    agent: z.string().min(1).max(128),
    state: z.enum(AGENT_STATUS_STATES).nullable()
  })
)
export const PLUGIN_LIVE_CHAT_API = {
  'agent.listLiveChats': spec({
    summary:
      'Open Native Chat tabs in the given workspace on this host, including Bot Home and side chats when published as tabs. Title is the published tab label, state is null if unknown. sessionId identifies the current native chat, not a provider ID or a /clear lineage root. No message contents, transcript paths or provider history. Re-read on agent.liveChats.changed. An unsupported host returns unavailable.',
    since: 11,
    scope: 'any-workspace',
    capability: 'agent:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({ workspaceId: pluginWorkspaceIdSchema })),
    result: lazyZodSchema(() =>
      z.object({
        workspaceId: pluginWorkspaceIdSchema,
        hostId: z.literal('local'),
        sessions: z.array(pluginLiveChatRow).max(PLUGIN_LIVE_CHAT_LIMIT),
        truncated: z.boolean(),
        unverifiable: z.boolean()
      })
    )
  })
}

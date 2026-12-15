import { z } from 'zod'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'

export function pluginChatSessionId(value: string): string | null {
  return parseOrcaSessionAddress(value) ?? (isOrcaSessionId(value) ? value : null)
}

const chatOpenReason = lazyZodSchema(() =>
  z.enum([
    'superseded',
    'not-open',
    'not-found',
    'archived',
    'workspace-missing',
    'unsupported',
    'host-unreachable'
  ])
)

export const pluginChatOpenResult = lazyZodSchema(() =>
  z.union([
    z.strictObject({ focused: z.literal(true), restored: z.boolean() }),
    z.strictObject({
      focused: z.literal(false),
      restored: z.literal(false),
      reason: chatOpenReason
    })
  ])
)

export type PluginChatOpenResult = z.infer<typeof pluginChatOpenResult>

export const PLUGIN_CHAT_NAVIGATION_API = {
  'agent.openChat': spec({
    summary:
      "Shows an existing native chat for a local workspace in Orca's desktop window without waking agents. Pass the workspace.list ID and the Orca session ID. Restores a closed tab by default. Check host.has on older Orca releases.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({
        /** The id of a local workspace from workspace.list. */
        workspaceId: pluginWorkspaceIdSchema,
        /** A bare Orca session id or an orca_session_id: address. */
        orcaSessionId: z
          .string()
          .min(1)
          .max(160)
          .refine((value) => pluginChatSessionId(value) !== null),
        /** Defaults to true. Set false to only show an already open tab. */
        restore: z.boolean().optional()
      })
    ),
    result: pluginChatOpenResult
  })
}

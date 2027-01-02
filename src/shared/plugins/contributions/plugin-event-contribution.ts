import { z } from 'zod'
import { PLUGIN_ENUM_SINCE_KEY } from '../manifest/plugin-engine-floor-keys'
import {
  pluginFieldDoc,
  PLUGIN_MANIFEST_V2_SINCE,
  PLUGIN_PANEL_BRIDGE_SINCE,
  PLUGIN_SCHEMA_SINCE_V1
} from '../manifest/plugin-schema-field-docs'
import type { PluginCapabilityKind } from '../capabilities/plugin-capabilities'
import { PLUGIN_EDITOR_TYPOGRAPHY_SINCE } from '../workers/plugin-host-api-editor-typography'

/** Domain events a plugin can subscribe to in v0. Closed set: server-side
 *  filtering means plugins only ever receive what they subscribed to. */
export const PLUGIN_EVENT_NAMES = [
  'workspace.created',
  'workspace.removed',
  'agent.status.changed',
  'workspace.changed',
  'editor.typography.changed',
  'bot.item.committed'
] as const
export const PLUGIN_PANEL_EVENT_NAMES = PLUGIN_EVENT_NAMES.filter(
  (event) => event !== 'bot.item.committed'
)

export const PLUGIN_BOT_ITEM_EVENT_SINCE = '1.4.312'
export const PLUGIN_EVENT_SUBSCRIPTION_LIMIT = PLUGIN_EVENT_NAMES.length

export type PluginEventName = (typeof PLUGIN_EVENT_NAMES)[number]

/** The release each event arrived in; engines.orca must cover every one a plugin subscribes to. */
export const PLUGIN_EVENT_SINCE: Record<PluginEventName, string> = {
  'workspace.created': PLUGIN_MANIFEST_V2_SINCE,
  'workspace.removed': PLUGIN_MANIFEST_V2_SINCE,
  'agent.status.changed': PLUGIN_SCHEMA_SINCE_V1,
  'workspace.changed': PLUGIN_PANEL_BRIDGE_SINCE,
  'editor.typography.changed': PLUGIN_EDITOR_TYPOGRAPHY_SINCE,
  'bot.item.committed': PLUGIN_BOT_ITEM_EVENT_SINCE
}

/** Format 1 event names, rewritten on parse and still dispatched to handlers registered under them. */
export const PLUGIN_V1_EVENT_ALIASES: ReadonlyMap<string, PluginEventName> = new Map([
  ['worktree.created', 'workspace.created'],
  ['worktree.removed', 'workspace.removed']
])

/** Each event is gated by the read capability of its domain, never a blanket event grant.
 *  Null: the domain is not sensitive, so any approved plugin may listen. */
export const PLUGIN_EVENT_CAPABILITY: Record<PluginEventName, PluginCapabilityKind | null> = {
  'workspace.created': 'workspace:read',
  'workspace.removed': 'workspace:read',
  'agent.status.changed': 'agent:read',
  'workspace.changed': 'workspace:read',
  'editor.typography.changed': null,
  'bot.item.committed': 'workspace:read'
}

/** Whether a plugin with these grants (null: not approved) may hear `event`. */
export function pluginEventCapabilityGranted(
  event: PluginEventName,
  granted: readonly PluginCapabilityKind[] | null | undefined
): boolean {
  const required = PLUGIN_EVENT_CAPABILITY[event]
  return Boolean(granted) && (required === null || granted?.includes(required) === true)
}

export const pluginEventContributionSchema = z
  .object({
    on: z.enum(PLUGIN_EVENT_NAMES).meta({
      ...pluginFieldDoc('Event delivered to the plugin worker.', PLUGIN_SCHEMA_SINCE_V1),
      [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_EVENT_SINCE
    }),
    scope: z
      .object({
        botId: z
          .string()
          .min(1)
          .max(256)
          .meta(pluginFieldDoc('The Item owner bot ID.', PLUGIN_BOT_ITEM_EVENT_SINCE)),
        workspaceId: z
          .string()
          .min(1)
          .max(2048)
          .meta(pluginFieldDoc('The bot folder workspace ID.', PLUGIN_BOT_ITEM_EVENT_SINCE)),
        slackTeamId: z
          .string()
          .regex(/^[A-Z0-9]+$/)
          .max(64)
          .meta(pluginFieldDoc('The Slack team ID.', PLUGIN_BOT_ITEM_EVENT_SINCE))
      })
      .strict()
      .optional()
      .meta(
        pluginFieldDoc(
          'Required for bot.item.committed. Exact bot, Orca workspace and Slack team.',
          PLUGIN_BOT_ITEM_EVENT_SINCE
        )
      )
  })
  .strict()
  .meta({
    id: 'EventContribution',
    oneOf: [
      { properties: { on: { const: 'bot.item.committed' } }, required: ['scope'] },
      { properties: { on: { enum: PLUGIN_PANEL_EVENT_NAMES } }, not: { required: ['scope'] } }
    ],
    description:
      "An event subscription. Requires `main`, the `trusted-worker` execution profile and the capability of the event's domain: `workspace:read` for workspace events, `agent:read` for agent events. Editor events need no capability."
  })

export type PluginEventContribution = z.infer<typeof pluginEventContributionSchema>

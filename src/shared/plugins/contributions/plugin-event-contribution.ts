import { z } from 'zod'
import { PLUGIN_ENUM_SINCE_KEY } from '../manifest/plugin-engine-floor-keys'
import {
  pluginFieldDoc,
  PLUGIN_MANIFEST_V2_SINCE,
  PLUGIN_PANEL_BRIDGE_SINCE,
  PLUGIN_SCHEMA_SINCE_V1,
  PLUGIN_TOOL_OUTCOMES_SINCE
} from '../manifest/plugin-schema-field-docs'
import type { PluginCapabilityKind } from '../capabilities/plugin-capabilities'
import { PLUGIN_EDITOR_TYPOGRAPHY_SINCE } from '../workers/plugin-host-api-editor-typography'

/** Domain events a plugin can subscribe to in v0. Closed set: server-side
 *  filtering means plugins only ever receive what they subscribed to. */
export const PLUGIN_EVENT_NAMES = [
  'workspace.created',
  'workspace.removed',
  'agent.status.changed',
  'agent.tool.completed',
  'workspace.changed',
  'editor.typography.changed'
] as const
export const PLUGIN_EVENT_SUBSCRIPTION_LIMIT = PLUGIN_EVENT_NAMES.length

export type PluginEventName = (typeof PLUGIN_EVENT_NAMES)[number]

/** The release each event arrived in; engines.orca must cover every one a plugin subscribes to. */
export const PLUGIN_EVENT_SINCE: Record<PluginEventName, string> = {
  'workspace.created': PLUGIN_MANIFEST_V2_SINCE,
  'workspace.removed': PLUGIN_MANIFEST_V2_SINCE,
  'agent.status.changed': PLUGIN_SCHEMA_SINCE_V1,
  'agent.tool.completed': PLUGIN_TOOL_OUTCOMES_SINCE,
  'workspace.changed': PLUGIN_PANEL_BRIDGE_SINCE,
  'editor.typography.changed': PLUGIN_EDITOR_TYPOGRAPHY_SINCE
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
  'agent.tool.completed': 'tool-outcomes:read',
  'workspace.changed': 'workspace:read',
  'editor.typography.changed': null
}

/** Whether a plugin with these grants (null: not approved) may hear `event`. */
export function pluginEventCapabilityGranted(
  event: PluginEventName,
  granted: readonly string[] | null | undefined
): boolean {
  const required = PLUGIN_EVENT_CAPABILITY[event]
  return Boolean(granted) && (required === null || granted?.includes(required) === true)
}

export const pluginEventContributionSchema = z
  .object({
    on: z.enum(PLUGIN_EVENT_NAMES).meta({
      ...pluginFieldDoc(
        `Event delivered to the plugin worker. \`agent.tool.completed\` requires \`engines.orca\` \`>=${PLUGIN_TOOL_OUTCOMES_SINCE}\`.`,
        PLUGIN_SCHEMA_SINCE_V1
      ),
      [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_EVENT_SINCE
    })
  })
  .strict()
  .meta({
    id: 'EventContribution',
    description:
      'An event subscription. Requires `main`, the `trusted-worker` execution profile and `workspace:read` for workspace events, `agent:read` for agent status or `tool-outcomes:read` for chat tool outcomes. Editor events need no capability.'
  })

export type PluginEventContribution = z.infer<typeof pluginEventContributionSchema>

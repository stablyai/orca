import type { z } from 'zod'
import type { PluginCapabilityKind } from '../capabilities/plugin-capabilities'
import type { PluginEventName } from '../manifest/plugin-manifest'
import type { pluginWorkspaceContextSchema } from '../workers/plugin-host-api'
import { workspaceChangedPayloadSchema } from './plugin-events'

type PluginWorkspaceContext = z.output<typeof pluginWorkspaceContextSchema>

/** The capability `activeSessionId` needs: `agents.list` gives session ids only with it. */
const ACTIVE_SESSION_CAPABILITY: PluginCapabilityKind = 'agent:read'

/** What a plugin with these grants may see of a context: the session id only with `agent:read`. */
export function pluginGrantedWorkspaceContext(
  context: PluginWorkspaceContext,
  granted: readonly string[] | null | undefined
): PluginWorkspaceContext {
  if (!context?.activeSessionId || granted?.includes(ACTIVE_SESSION_CAPABILITY)) {
    return context
  }
  const { activeSessionId: _gated, ...visible } = context
  return visible
}

/**
 * An event payload as a plugin with these grants gets it.
 * Why shared: main delivers events through it, and `mountWorker` must hand a test the same payload.
 */
export function pluginGrantedEventPayload(
  event: PluginEventName,
  payload: unknown,
  granted: readonly string[] | null | undefined
): unknown {
  const changed = event === 'workspace.changed' && workspaceChangedPayloadSchema.safeParse(payload)
  return changed && changed.success
    ? { context: pluginGrantedWorkspaceContext(changed.data.context, granted) }
    : payload
}

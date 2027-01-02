import type { PluginEventName } from '../contributions/plugin-event-contribution'
import type { PluginHookName } from '../contributions/plugin-hook-contribution'
import type { PluginCliApprovalOutcome } from '../installation/plugin-cli-replies'
import type { PluginJsonValue } from '../workers/plugin-host-api-storage-schemas'

export type PluginDevLoadResult = {
  path: string
  pluginKey: string
  /** False when the folder was already loaded and this only reloaded it. A folder added by a
   *  load that was refused (approval or invalid) counts as added by the next load that succeeds. */
  added: boolean
  approval: PluginCliApprovalOutcome
}

export type PluginDevEmitResult = {
  pluginKey: string
  event: PluginEventName
  /** `panels`: open panels of this plugin that subscribed with `orca.on(event)`. */
  delivered: { worker: boolean; panels: number }
}

export type PluginDevHookResult = {
  pluginKey: string
  event: PluginHookName
  decision: { kind: 'continue'; event: unknown } | { kind: 'deny'; reason: string }
}

export type PluginDevRequestResult = { pluginKey: string; name: string; result: PluginJsonValue }

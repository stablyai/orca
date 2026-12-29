import type { PluginUsageProviderPatch } from './plugin-usage-provider-contribution'

/** Runtime readings workers published, by plugin key then provider id; main pushes it to the renderer. */
export type PluginUsageProviderOverrides = Readonly<
  Record<string, Readonly<Record<string, PluginUsageProviderPatch>>>
>

/** main → renderer: a new PluginUsageProviderOverrides snapshot. */
export const PLUGIN_USAGE_PROVIDERS_CHANGED_CHANNEL = 'plugins:usageProvidersChanged'

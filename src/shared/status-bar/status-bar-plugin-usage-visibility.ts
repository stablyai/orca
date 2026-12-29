import {
  isPluginUsageProviderId,
  type PluginUsageProviderId
} from '../agent-usage/rate-limits/rate-limit-types'

const MAX_HIDDEN_STATUS_BAR_PLUGIN_USAGE_PROVIDERS = 500

/** Plugin usage provider IDs hidden from the bottom status bar; new plugins default to visible. */
export function normalizeHiddenStatusBarPluginUsageProviders(
  value: unknown
): PluginUsageProviderId[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<PluginUsageProviderId>()
  for (const entry of value) {
    if (typeof entry === 'string' && isPluginUsageProviderId(entry)) {
      seen.add(entry)
    }
  }
  return [...seen].slice(-MAX_HIDDEN_STATUS_BAR_PLUGIN_USAGE_PROVIDERS)
}

export function isPluginUsageProviderHiddenInStatusBar(
  providerId: PluginUsageProviderId,
  hidden: readonly string[] | undefined
): boolean {
  return Array.isArray(hidden) && hidden.includes(providerId)
}

export function toggleHiddenStatusBarPluginUsageProvider(
  hidden: readonly string[] | undefined,
  providerId: PluginUsageProviderId
): PluginUsageProviderId[] {
  const normalized = normalizeHiddenStatusBarPluginUsageProviders(hidden)
  if (normalized.includes(providerId)) {
    return normalized.filter((id) => id !== providerId)
  }
  return [...normalized, providerId].slice(-MAX_HIDDEN_STATUS_BAR_PLUGIN_USAGE_PROVIDERS)
}

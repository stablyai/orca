import type {
  PluginUsageProviderContribution,
  PluginUsageProviderPatch,
  PluginUsageProviderWindow
} from '../../plugins/contributions/plugin-usage-provider-contribution'
import type {
  PluginUsageProviderId,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from './rate-limit-types'

const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080
const MONTHLY_WINDOW_MINUTES = 43_200

export function pluginUsageProviderId(
  pluginKey: string,
  providerId: string
): PluginUsageProviderId {
  return `plugin:${pluginKey}/${providerId}`
}

function toRateLimitWindow(entry: PluginUsageProviderWindow): RateLimitWindow {
  const usedPercent = Number.isFinite(entry.usedPercent)
    ? Math.max(0, Math.min(100, entry.usedPercent))
    : 0
  return {
    usedPercent,
    windowMinutes: entry.windowMinutes ?? 0,
    resetsAt:
      typeof entry.resetsAt === 'number' && Number.isFinite(entry.resetsAt) ? entry.resetsAt : null,
    resetDescription: entry.resetDescription ?? null
  }
}

/**
 * Converts a plugin's declared usage provider plus its latest worker reading into the native
 * `ProviderRateLimits` shape rendered in the status bar and Usage popover.
 */
export function pluginUsageProviderToRateLimits(input: {
  pluginKey: string
  pluginName: string
  declared: PluginUsageProviderContribution
  patch?: PluginUsageProviderPatch
}): ProviderRateLimits | null {
  const { pluginKey, pluginName, declared, patch } = input
  if (patch?.visible === false) {
    return null
  }

  let session: RateLimitWindow | null = null
  let weekly: RateLimitWindow | null = null
  let monthly: RateLimitWindow | null = null
  const buckets: RateLimitBucket[] = []

  for (const entry of patch?.windows ?? []) {
    const window = toRateLimitWindow(entry)
    if (window.windowMinutes === SESSION_WINDOW_MINUTES && session === null) {
      session = window
    } else if (window.windowMinutes === WEEKLY_WINDOW_MINUTES && weekly === null) {
      weekly = window
    } else if (window.windowMinutes === MONTHLY_WINDOW_MINUTES && monthly === null) {
      monthly = window
    } else {
      buckets.push({
        ...window,
        name: entry.label
      })
    }
  }

  const status = patch?.status ?? 'fetching'
  const failureKind = patch?.failureKind ?? undefined

  return {
    provider: pluginUsageProviderId(pluginKey, declared.id),
    session,
    weekly,
    ...(monthly ? { monthly } : {}),
    ...(buckets.length > 0 ? { buckets } : {}),
    ...(patch?.planType !== undefined ? { planType: patch.planType } : {}),
    updatedAt: patch?.updatedAt ?? 0,
    error: patch?.error ?? null,
    status,
    ...(failureKind ? { usageMetadata: { failureKind } } : {}),
    pluginProvider: {
      pluginKey,
      pluginName,
      providerId: declared.id,
      displayName: declared.name,
      ...(declared.icon ? { icon: declared.icon } : {}),
      ...((patch?.estimated ?? declared.estimated) ? { estimated: true } : {}),
      ...(patch?.detail !== undefined ? { detail: patch.detail } : {}),
      ...(declared.refreshCommand ? { refreshCommandId: declared.refreshCommand } : {})
    }
  }
}

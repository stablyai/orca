import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import { isUsageProviderId } from './usage-provider-windows'

type Provider = ProviderRateLimits['provider']

/** A fixed provider order for the status bar and usage popover; null keeps them least left first. */
export type UsageOrder = Provider[] | null

export function normalizeUsageOrder(value: unknown): UsageOrder {
  const known = Array.isArray(value) ? [...new Set(value.filter(isUsageProviderId))] : []
  return known.length > 0 ? known : null
}

/** The order after one shown chip is dropped on another; providers not shown keep their places. */
export function moveUsageProvider(
  saved: UsageOrder,
  listed: readonly Provider[],
  shown: readonly Provider[],
  from: Provider,
  to: Provider
): Provider[] {
  const moved = [...shown]
  moved.splice(shown.indexOf(to), 0, ...moved.splice(shown.indexOf(from), 1))
  const all = [...new Set([...(saved ?? []), ...listed])]
  let next = 0
  return all.map((provider) => (shown.includes(provider) ? moved[next++]! : provider))
}

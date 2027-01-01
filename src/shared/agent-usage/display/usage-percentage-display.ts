export type UsagePercentageDisplay = 'used' | 'remaining'

// Why: missing settings preserve the consumption-meter behavior introduced in #8167.
export const DEFAULT_USAGE_PERCENTAGE_DISPLAY: UsagePercentageDisplay = 'used'

export function normalizeUsagePercentageDisplay(value: unknown): UsagePercentageDisplay {
  return value === 'used' || value === 'remaining' ? value : DEFAULT_USAGE_PERCENTAGE_DISPLAY
}

/** Providers that override the default; a missing id follows `usagePercentageDisplay`. */
export type UsagePercentageDisplayByProvider = Readonly<Record<string, UsagePercentageDisplay>>

// Unknown provider ids are kept so a newer build's choice survives a downgrade.
export function normalizeUsagePercentageDisplayByProvider(
  value: unknown
): UsagePercentageDisplayByProvider {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, UsagePercentageDisplay] =>
        entry[1] === 'used' || entry[1] === 'remaining'
    )
  )
}

// Only a successful read of a missing key means there are no overrides to preserve.
export function decodeStoredUsageOverrides(
  raw: string | null | undefined
): UsagePercentageDisplayByProvider | undefined {
  if (raw === null) {
    return {}
  }
  if (!raw) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? normalizeUsagePercentageDisplayByProvider(parsed)
      : undefined
  } catch {
    return undefined
  }
}

export function resolveUsagePercentageDisplay(
  fallback: unknown,
  byProvider: UsagePercentageDisplayByProvider | undefined,
  provider: string | undefined
): UsagePercentageDisplay {
  return provider && byProvider && Object.hasOwn(byProvider, provider)
    ? normalizeUsagePercentageDisplay(byProvider[provider])
    : normalizeUsagePercentageDisplay(fallback)
}

// Share clamp/round for bar and label; finite raw and pre-clamped inputs then display identically (#7574).
export function clampUsedPercent(usedPercent: number): number {
  if (!Number.isFinite(usedPercent)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round(usedPercent)))
}

/** Used % at which usage turns yellow (20% or less left). */
export const USAGE_WARNING_PERCENT = 80
/** Used % at which usage turns red (10% or less left). */
export const USAGE_URGENT_PERCENT = 90

export type UsageHealthTone = 'healthy' | 'warning' | 'urgent'

/** Tone always follows consumption, whichever percentage the user chose to display. */
export function getUsageHealthTone(usedPercent: number): UsageHealthTone {
  const used = clampUsedPercent(usedPercent)
  if (used >= USAGE_URGENT_PERCENT) {
    return 'urgent'
  }
  if (used >= USAGE_WARNING_PERCENT) {
    return 'warning'
  }
  return 'healthy'
}

export function getDisplayedUsagePercentage(
  usedPercent: number,
  display: UsagePercentageDisplay
): number {
  if (!Number.isFinite(usedPercent)) {
    // Why: invalid provider data must not be presented as 100% remaining capacity.
    return 0
  }
  const boundedUsedPercent = Math.min(100, Math.max(0, usedPercent))
  // Round used before complementing so raw and pre-rounded inputs agree: 20.5 becomes 79 remaining, not 80 (#7574).
  const roundedUsedPercent = Math.round(boundedUsedPercent)
  return display === 'used' ? roundedUsedPercent : 100 - roundedUsedPercent
}

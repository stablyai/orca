import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'

export type StatusBarUsageWindowProvider = ProviderRateLimits['provider']

export const STATUS_BAR_USAGE_WINDOW_PROVIDERS: readonly StatusBarUsageWindowProvider[] = [
  'claude',
  'codex',
  'gemini',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'antigravity',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'mistral-vibe'
]

const STATUS_BAR_USAGE_WINDOW_PROVIDER_SET: ReadonlySet<string> = new Set(
  STATUS_BAR_USAGE_WINDOW_PROVIDERS
)

export const DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE = 'auto'
export const MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH = 200

/** Per-provider footer/roster window pin; `'auto'` (or absent) keeps Orca's built-in selection. */
export type StatusBarUsageWindowOverrides = Partial<Record<StatusBarUsageWindowProvider, string>>

const FIXED_WINDOW_KEYS = ['session', 'weekly', 'fableWeekly', 'monthly'] as const
type FixedWindowKey = (typeof FIXED_WINDOW_KEYS)[number]

const FIXED_WINDOW_KEY_SET: ReadonlySet<string> = new Set(FIXED_WINDOW_KEYS)
const BUCKET_SELECTOR_PREFIX = 'bucket:'

export type ResolvedStatusBarUsageWindow = {
  window: RateLimitWindow
  kind: FixedWindowKey | 'bucket'
  bucketName?: string
}

export function isStatusBarUsageWindowProvider(
  value: string
): value is StatusBarUsageWindowProvider {
  return STATUS_BAR_USAGE_WINDOW_PROVIDER_SET.has(value)
}

/** Coerces persisted/RPC input into `'auto'` or a bounded selector string. */
export function normalizeStatusBarUsageWindowPreference(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
  }
  const trimmed = value.trim()
  if (
    !trimmed ||
    trimmed === DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE ||
    trimmed.length > MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH
  ) {
    return DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
  }
  if (FIXED_WINDOW_KEY_SET.has(trimmed)) {
    return trimmed
  }
  if (trimmed.startsWith(BUCKET_SELECTOR_PREFIX)) {
    const encoded = trimmed.slice(BUCKET_SELECTOR_PREFIX.length)
    if (!encoded) {
      return DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
    }
    try {
      const canonical = `${BUCKET_SELECTOR_PREFIX}${encodeURIComponent(decodeURIComponent(encoded))}`
      return canonical.length > MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH
        ? DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
        : canonical
    } catch {
      return DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
    }
  }
  return DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
}

export function normalizeStatusBarUsageWindowOverrides(
  value: unknown
): StatusBarUsageWindowOverrides {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  const overrides: StatusBarUsageWindowOverrides = {}
  for (const [provider, raw] of Object.entries(value)) {
    if (!isStatusBarUsageWindowProvider(provider)) {
      continue
    }
    const normalized = normalizeStatusBarUsageWindowPreference(raw)
    if (normalized !== DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE) {
      overrides[provider] = normalized
    }
  }
  return overrides
}

export function getStatusBarUsageWindowPreference(
  overrides: StatusBarUsageWindowOverrides | null | undefined,
  provider: StatusBarUsageWindowProvider
): string {
  return normalizeStatusBarUsageWindowPreference(overrides?.[provider])
}

export function setStatusBarUsageWindowPreference(
  overrides: StatusBarUsageWindowOverrides | null | undefined,
  provider: StatusBarUsageWindowProvider,
  preference: string
): StatusBarUsageWindowOverrides {
  const next: StatusBarUsageWindowOverrides = { ...overrides }
  const normalized = normalizeStatusBarUsageWindowPreference(preference)
  if (normalized === DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE) {
    delete next[provider]
  } else {
    next[provider] = normalized
  }
  return next
}

/** Per-provider pin edits; `undefined` clears that provider back to `'auto'`. */
export type StatusBarUsageWindowOverridesPatch = Partial<
  Record<StatusBarUsageWindowProvider, string | undefined>
>

/** Wire-safe pin patch for `ui.set`: JSON drops `undefined`, so `null` clears a provider. */
export type StatusBarUsageWindowOverridesWirePatch = Partial<
  Record<StatusBarUsageWindowProvider, string | null>
>

export function toStatusBarUsageWindowOverridesWirePatch(
  patch: StatusBarUsageWindowOverridesPatch
): StatusBarUsageWindowOverridesWirePatch {
  const wire: StatusBarUsageWindowOverridesWirePatch = {}
  for (const provider of STATUS_BAR_USAGE_WINDOW_PROVIDERS) {
    if (provider in patch) {
      wire[provider] = patch[provider] ?? null
    }
  }
  return wire
}

export function diffStatusBarUsageWindowOverrides(
  base: StatusBarUsageWindowOverrides | null | undefined,
  next: StatusBarUsageWindowOverrides | null | undefined
): StatusBarUsageWindowOverridesPatch {
  const normalizedBase = normalizeStatusBarUsageWindowOverrides(base)
  const normalizedNext = normalizeStatusBarUsageWindowOverrides(next)
  const patch: StatusBarUsageWindowOverridesPatch = {}
  for (const provider of STATUS_BAR_USAGE_WINDOW_PROVIDERS) {
    const before = normalizedBase[provider]
    const after = normalizedNext[provider]
    if (before !== after) {
      patch[provider] = after
    }
  }
  return patch
}

export function applyStatusBarUsageWindowOverridesPatch(
  base: StatusBarUsageWindowOverrides | null | undefined,
  patch: Partial<Record<StatusBarUsageWindowProvider, string | null | undefined>> | null | undefined
): StatusBarUsageWindowOverrides {
  const result = normalizeStatusBarUsageWindowOverrides(base)
  if (!patch || typeof patch !== 'object') {
    return result
  }
  for (const provider of STATUS_BAR_USAGE_WINDOW_PROVIDERS) {
    if (!(provider in patch)) {
      continue
    }
    const value = patch[provider]
    if (value !== undefined && value !== null && typeof value !== 'string') {
      continue
    }
    const normalized =
      value == null
        ? DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE
        : normalizeStatusBarUsageWindowPreference(value)
    if (normalized === DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE) {
      delete result[provider]
    } else {
      result[provider] = normalized
    }
  }
  return result
}

export function buildBucketWindowSelector(bucket: { id?: string; name: string }): string {
  return `${BUCKET_SELECTOR_PREFIX}${encodeURIComponent(bucket.id ?? bucket.name)}`
}

function isFixedWindowKey(value: string): value is FixedWindowKey {
  return FIXED_WINDOW_KEY_SET.has(value)
}

function fixedWindowFor(p: ProviderRateLimits, key: FixedWindowKey): RateLimitWindow | null {
  switch (key) {
    case 'session':
      return p.session ?? null
    case 'weekly':
      return p.weekly ?? null
    case 'fableWeekly':
      return p.fableWeekly ?? null
    case 'monthly':
      return p.monthly ?? null
  }
}

function findBucketByTarget(
  buckets: readonly RateLimitBucket[] | undefined,
  target: string
): RateLimitBucket | undefined {
  return (
    buckets?.find((entry) => entry.id === target) ?? buckets?.find((entry) => entry.name === target)
  )
}

/** Resolves a pin to a concrete window in the current snapshot, or null to fall back to built-in. */
export function resolveStatusBarUsageWindow(
  p: ProviderRateLimits | null | undefined,
  preference: string | null | undefined
): ResolvedStatusBarUsageWindow | null {
  const normalized = normalizeStatusBarUsageWindowPreference(preference)
  if (!p || normalized === DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE) {
    return null
  }
  if (isFixedWindowKey(normalized)) {
    const window = fixedWindowFor(p, normalized)
    return window ? { window, kind: normalized } : null
  }
  const target = decodeURIComponent(normalized.slice(BUCKET_SELECTOR_PREFIX.length))
  const bucket = findBucketByTarget(p.buckets, target)
  return bucket ? { window: bucket, kind: 'bucket', bucketName: bucket.name } : null
}

export type StatusBarUsageWindowOption = {
  value: string
  kind: 'auto' | FixedWindowKey | 'bucket'
  bucketName?: string
  label: string
}

/**
 * Selectable window options for a provider snapshot. Always starts with `'auto'`; the current pin
 * is included even when its window is absent from this refresh so the picker never loses it.
 */
export function listStatusBarUsageWindowOptions(
  p: ProviderRateLimits | null | undefined,
  labels: {
    auto: string
    session: string
    weekly: string
    fableWeekly: string
    monthly: string
  },
  currentPreference?: string,
  formatBucketLabel?: (bucket: { name: string; group?: string }) => string
): StatusBarUsageWindowOption[] {
  const options: StatusBarUsageWindowOption[] = [
    { value: DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE, kind: 'auto', label: labels.auto }
  ]
  const seen = new Set<string>([DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE])
  const push = (option: StatusBarUsageWindowOption): void => {
    if (!seen.has(option.value)) {
      seen.add(option.value)
      options.push(option)
    }
  }

  if (p) {
    if (p.session) {
      push({ value: 'session', kind: 'session', label: labels.session })
    }
    if (p.weekly) {
      push({ value: 'weekly', kind: 'weekly', label: labels.weekly })
    }
    if (p.fableWeekly) {
      push({ value: 'fableWeekly', kind: 'fableWeekly', label: labels.fableWeekly })
    }
    if (p.monthly) {
      push({ value: 'monthly', kind: 'monthly', label: labels.monthly })
    }
    for (const bucket of p.buckets ?? []) {
      const selector = buildBucketWindowSelector(bucket)
      if (selector.length > MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH) {
        continue
      }
      push({
        value: selector,
        kind: 'bucket',
        bucketName: bucket.name,
        label: formatBucketLabel ? formatBucketLabel(bucket) : bucket.name
      })
    }
  }

  const current = normalizeStatusBarUsageWindowPreference(currentPreference)
  if (current !== DEFAULT_STATUS_BAR_USAGE_WINDOW_PREFERENCE && !seen.has(current)) {
    if (isFixedWindowKey(current)) {
      push({ value: current, kind: current, label: labels[current] })
    } else {
      const decoded = decodeURIComponent(current.slice(BUCKET_SELECTOR_PREFIX.length))
      const bucket = findBucketByTarget(p?.buckets, decoded)
      push({
        value: current,
        kind: 'bucket',
        bucketName: bucket?.name ?? decoded,
        label: bucket ? (formatBucketLabel ? formatBucketLabel(bucket) : bucket.name) : decoded
      })
    }
  }
  return options
}

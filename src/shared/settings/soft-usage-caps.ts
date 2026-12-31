import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isReservedPrototypeKey } from '../validation/settings-object-guards'

export const SOFT_USAGE_CAP_MIN_PERCENT = 1
export const SOFT_USAGE_CAP_MAX_PERCENT = 99

export const SOFT_USAGE_CAP_PROVIDERS = ['claude', 'codex', 'antigravity'] as const
export type SoftUsageCapProvider = (typeof SOFT_USAGE_CAP_PROVIDERS)[number]

export const isSoftUsageCapProvider = (key: string): key is SoftUsageCapProvider =>
  SOFT_USAGE_CAP_PROVIDERS.some((provider) => provider === key)

export type AccountSoftUsageCap = {
  /** Stop using this account once the 5h/session window reaches this percentage (1..99). */
  sessionPercent?: number
  /** Stop using this account once the weekly window reaches this percentage (1..99). */
  weeklyPercent?: number
}

type ProviderSoftUsageCaps = Record<string, AccountSoftUsageCap>

export type SoftUsageCaps = Partial<Record<SoftUsageCapProvider, ProviderSoftUsageCaps>>

export const SoftUsageCapPercentSchema = lazyZodSchema(() =>
  z.number().int().min(SOFT_USAGE_CAP_MIN_PERCENT).max(SOFT_USAGE_CAP_MAX_PERCENT)
)

export const AccountSoftUsageCapSchema = lazyZodSchema(() =>
  z
    .object({
      sessionPercent: SoftUsageCapPercentSchema.optional(),
      weeklyPercent: SoftUsageCapPercentSchema.optional()
    })
    .strict()
)

export const SoftUsageCapsSchema = lazyZodSchema(() => {
  const providerCaps = z.record(z.string().min(1), AccountSoftUsageCapSchema).optional()
  return z.object({
    claude: providerCaps,
    codex: providerCaps,
    antigravity: providerCaps
  } satisfies Record<SoftUsageCapProvider, z.ZodType>)
})

function isValidSoftUsageCapPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= SOFT_USAGE_CAP_MIN_PERCENT &&
    value <= SOFT_USAGE_CAP_MAX_PERCENT
  )
}

function normalizeAccountSoftUsageCap(raw: unknown): AccountSoftUsageCap | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const sessionRaw = Object.hasOwn(raw, 'sessionPercent')
    ? Reflect.get(raw, 'sessionPercent')
    : undefined
  const weeklyRaw = Object.hasOwn(raw, 'weeklyPercent')
    ? Reflect.get(raw, 'weeklyPercent')
    : undefined
  const sessionPercent = isValidSoftUsageCapPercent(sessionRaw) ? sessionRaw : undefined
  const weeklyPercent = isValidSoftUsageCapPercent(weeklyRaw) ? weeklyRaw : undefined
  if (sessionPercent === undefined && weeklyPercent === undefined) {
    return undefined
  }
  return {
    ...(sessionPercent !== undefined ? { sessionPercent } : {}),
    ...(weeklyPercent !== undefined ? { weeklyPercent } : {})
  }
}

export function normalizeProviderSoftUsageCaps(
  raw: unknown,
  allowedIds?: ReadonlySet<string> | null
): ProviderSoftUsageCaps | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const next: ProviderSoftUsageCaps = {}
  let count = 0
  for (const [accountId, entry] of Object.entries(raw)) {
    if (
      accountId.length === 0 ||
      isReservedPrototypeKey(accountId) ||
      (allowedIds && !allowedIds.has(accountId))
    ) {
      continue
    }
    const normalized = normalizeAccountSoftUsageCap(entry)
    if (normalized) {
      next[accountId] = normalized
      count += 1
    }
  }
  return count > 0 ? next : undefined
}

export function normalizeSoftUsageCaps(
  raw: unknown,
  rosters?: {
    claude?: readonly { id: string }[]
    codex?: readonly { id: string }[]
  }
): SoftUsageCaps {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const result: SoftUsageCaps = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isSoftUsageCapProvider(key)) {
      continue
    }
    const allowed =
      (key === 'claude' || key === 'codex') && rosters?.[key]
        ? new Set(rosters[key].map((account) => account.id))
        : null
    const providerCaps = normalizeProviderSoftUsageCaps(value, allowed)
    if (providerCaps) {
      result[key] = providerCaps
    }
  }
  return result
}

export function readAccountSoftUsageCap(
  settings: { softUsageCaps?: SoftUsageCaps } | undefined,
  provider: SoftUsageCapProvider,
  accountId: string | null | undefined
): AccountSoftUsageCap | undefined {
  if (!accountId || isReservedPrototypeKey(accountId)) {
    return undefined
  }
  const providerCaps = settings?.softUsageCaps?.[provider]
  if (!providerCaps || !Object.hasOwn(providerCaps, accountId)) {
    return undefined
  }
  return normalizeAccountSoftUsageCap(providerCaps[accountId])
}

function sameAccountSoftUsageCap(
  left: AccountSoftUsageCap | undefined,
  right: AccountSoftUsageCap | undefined
): boolean {
  return (
    left?.sessionPercent === right?.sessionPercent && left?.weeklyPercent === right?.weeklyPercent
  )
}

export function sameProviderSoftUsageCaps(
  left: ProviderSoftUsageCaps | undefined,
  right: ProviderSoftUsageCaps | undefined
): boolean {
  if (left === right) {
    return true
  }
  const leftKeys = left ? Object.keys(left) : []
  const rightKeys = right ? Object.keys(right) : []
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  return leftKeys.every(
    (key) =>
      Boolean(right && Object.hasOwn(right, key)) &&
      sameAccountSoftUsageCap(left?.[key], right?.[key])
  )
}

export function withAccountSoftUsageCap(
  current: ProviderSoftUsageCaps | undefined,
  accountId: string,
  cap: AccountSoftUsageCap | null | undefined
): ProviderSoftUsageCaps {
  const next: ProviderSoftUsageCaps = { ...normalizeProviderSoftUsageCaps(current) }
  const normalized = cap ? normalizeAccountSoftUsageCap(cap) : undefined
  if (normalized && accountId.length > 0 && !isReservedPrototypeKey(accountId)) {
    next[accountId] = normalized
  } else {
    delete next[accountId]
  }
  return next
}

type PersistedManualSoftCapOverride = {
  accountId: string
  floor: number
  capKey: string
  baselineCaptured: boolean
  suppressed: Record<string, number | null>
}

export type ManualSoftCapOverrides = Partial<
  Record<SoftUsageCapProvider, PersistedManualSoftCapOverride>
>

function normalizePersistedManualSoftCapOverride(
  raw: unknown
): PersistedManualSoftCapOverride | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const accountId = Object.hasOwn(raw, 'accountId') ? Reflect.get(raw, 'accountId') : undefined
  const floor = Object.hasOwn(raw, 'floor') ? Reflect.get(raw, 'floor') : undefined
  const capKey = Object.hasOwn(raw, 'capKey') ? Reflect.get(raw, 'capKey') : undefined
  const baselineCaptured = Object.hasOwn(raw, 'baselineCaptured')
    ? Reflect.get(raw, 'baselineCaptured')
    : undefined
  const suppressedRaw = Object.hasOwn(raw, 'suppressed')
    ? Reflect.get(raw, 'suppressed')
    : undefined
  if (
    typeof accountId !== 'string' ||
    accountId.length === 0 ||
    isReservedPrototypeKey(accountId) ||
    typeof floor !== 'number' ||
    !Number.isFinite(floor) ||
    floor <= 0 ||
    typeof capKey !== 'string' ||
    typeof baselineCaptured !== 'boolean' ||
    !suppressedRaw ||
    typeof suppressedRaw !== 'object' ||
    Array.isArray(suppressedRaw)
  ) {
    return undefined
  }
  const suppressed: Record<string, number | null> = {}
  for (const [key, resetAt] of Object.entries(suppressedRaw)) {
    if (key.length === 0 || isReservedPrototypeKey(key)) {
      return undefined
    }
    if (resetAt !== null && (typeof resetAt !== 'number' || !Number.isFinite(resetAt))) {
      return undefined
    }
    suppressed[key] = resetAt
  }
  return { accountId, floor, capKey, baselineCaptured, suppressed }
}

export function isValidManualSoftCapOverrides(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false
  }
  for (const [provider, entry] of Object.entries(raw)) {
    if (!isSoftUsageCapProvider(provider) || !normalizePersistedManualSoftCapOverride(entry)) {
      return false
    }
  }
  return true
}

export function normalizeManualSoftCapOverrides(raw: unknown): ManualSoftCapOverrides | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const result: ManualSoftCapOverrides = {}
  let count = 0
  for (const [provider, entry] of Object.entries(raw)) {
    if (!isSoftUsageCapProvider(provider)) {
      continue
    }
    const normalized = normalizePersistedManualSoftCapOverride(entry)
    if (normalized) {
      result[provider] = normalized
      count += 1
    }
  }
  return count > 0 ? result : undefined
}

function samePersistedManualSoftCapOverride(
  left: PersistedManualSoftCapOverride | undefined,
  right: PersistedManualSoftCapOverride | undefined
): boolean {
  if (!left || !right) {
    return left === right
  }
  if (
    left.accountId !== right.accountId ||
    left.floor !== right.floor ||
    left.capKey !== right.capKey ||
    left.baselineCaptured !== right.baselineCaptured
  ) {
    return false
  }
  const leftKeys = Object.keys(left.suppressed)
  const rightKeys = Object.keys(right.suppressed)
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  return leftKeys.every(
    (key) => Object.hasOwn(right.suppressed, key) && left.suppressed[key] === right.suppressed[key]
  )
}

export function sameManualSoftCapOverrides(
  left: ManualSoftCapOverrides | undefined,
  right: ManualSoftCapOverrides | undefined
): boolean {
  return SOFT_USAGE_CAP_PROVIDERS.every((provider) =>
    samePersistedManualSoftCapOverride(left?.[provider], right?.[provider])
  )
}

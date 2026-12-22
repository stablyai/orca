import { usageSignedOutAt } from './usage-sign-out'
import type { ProviderRateLimits, RateLimitWindow, UsageReadingAccount } from './rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../agent-accounts/host-system-default-usage'
import { isCodexUsageSignInRequired } from '../../agent-accounts/codex/codex-auth-errors'

type StampedReading = {
  provider: string
  error?: string | null
  session: unknown
  weekly: unknown
  status: string
  updatedAt: number
  usageMetadata?: {
    readingAccount?: UsageReadingAccount
    attemptedAccount?: UsageReadingAccount
    authFailureAccount?: UsageReadingAccount
    failureKind?: string
    authProvenance?: string
    signedOutAt?: number
    unverifiableOwner?: boolean
  }
}

/** Readings keyed by the account slot each one names, from one owner's snapshot. */
export type AccountUsageObservations<T extends StampedReading> = ReadonlyMap<string, T>

// A WSL slot belongs to one named distro, never to whichever distro is the default.
function slotKey(slot: UsageReadingAccount): string | null {
  if (slot.runtime === 'host') {
    return JSON.stringify([slot.accountId, 'host'])
  }
  return slot.wslDistro
    ? JSON.stringify([slot.accountId, 'wsl', slot.wslDistro.toLowerCase()])
    : null
}

export function isSameUsageSlot(
  left: UsageReadingAccount | null | undefined,
  right: UsageReadingAccount | null | undefined
): boolean {
  const key = left ? slotKey(left) : null
  return key !== null && right !== null && right !== undefined && key === slotKey(right)
}

// Windows and plan kept from an unnamed reading through a failed attempt belong to no one;
// the failure itself is still the tried account's state.
function readingSlot<T extends StampedReading>(
  reading: T
): { account: UsageReadingAccount; reading: T } | undefined {
  const metadata = reading.usageMetadata
  if (metadata?.readingAccount) {
    return { account: metadata.readingAccount, reading }
  }
  const attempted = metadata?.attemptedAccount ?? metadata?.authFailureAccount
  if (reading.status === 'ok' || !attempted) {
    return undefined
  }
  return {
    account: attempted,
    reading: {
      ...reading,
      session: null,
      weekly: null,
      fableWeekly: null,
      monthly: null,
      buckets: [],
      planType: null,
      extraUsage: null,
      rateLimitResetCredits: null
    }
  }
}

function attemptOnly(reading: StampedReading, prior: StampedReading) {
  const meta = reading.usageMetadata
  const source = prior.usageMetadata
  return (
    reading.status === 'error' &&
    !meta?.readingAccount &&
    !!source?.readingAccount &&
    reading.provider === prior.provider &&
    meta?.failureKind !== 'missing-credentials' &&
    meta?.failureKind !== 'usage-unavailable' &&
    !isCodexUsageSignInRequired({ ...reading, error: reading.error ?? null }) &&
    (meta?.signedOutAt ?? -Infinity) < prior.updatedAt &&
    (!meta?.authProvenance ||
      !source.authProvenance ||
      meta.authProvenance === source.authProvenance)
  )
}

/** Index by the slot each reading names, never by which row a roster marks selected: the
 *  selection can change while a fetch is in flight. Unstamped readings (older hosts) name no one. */
export function indexAccountUsageObservations<T extends StampedReading>(
  active: T | null | undefined,
  inactive: readonly { accountId: string; rateLimits: T | null }[] | null | undefined
): AccountUsageObservations<T> {
  const readings = new Map<string, T>()
  const add = (stored: T | null | undefined, cacheId?: string | null): void => {
    const slot = stored ? readingSlot(stored) : undefined
    const key = slot ? slotKey(slot.account) : null
    // A cached entry must name the account it is cached under.
    if (!slot || key === null || (cacheId !== undefined && cacheId !== slot.account.accountId)) {
      return
    }
    const current = readings.get(key)
    if (
      !current ||
      attemptOnly(current, slot.reading) ||
      (current.updatedAt < slot.reading.updatedAt && !attemptOnly(slot.reading, current))
    ) {
      readings.set(key, slot.reading)
    }
  }
  add(active)
  for (const entry of inactive ?? []) {
    // System default has no saved id, so the host caches its reading under a reserved key.
    const isHostSystemDefault =
      entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude ||
      entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.codex
    add(entry.rateLimits, isHostSystemDefault ? null : entry.accountId)
  }
  return readings
}

export function getObservedAccountUsage<T extends StampedReading>(
  observations: AccountUsageObservations<T>,
  slot: UsageReadingAccount
): T | null {
  const key = slotKey(slot)
  return key === null ? null : (observations.get(key) ?? null)
}

export function retainSpentWindows(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits,
  now: number
): ProviderRateLimits {
  const account = previous.usageMetadata?.readingAccount
  if (
    !account ||
    !isSameUsageSlot(account, fresh.usageMetadata?.attemptedAccount) ||
    usageSignedOutAt(fresh) !== undefined ||
    usageSignedOutAt(previous) !== undefined
  ) {
    return fresh
  }
  const spent = (window?: RateLimitWindow | null) =>
    window && window.usedPercent >= 100 && window.resetsAt != null && window.resetsAt > now
      ? window
      : null
  const windows = {
    session: spent(previous.session),
    weekly: spent(previous.weekly),
    monthly: spent(previous.monthly),
    fableWeekly: spent(previous.fableWeekly)
  }
  if (!Object.values(windows).some(Boolean)) {
    return fresh
  }
  return {
    ...fresh,
    ...windows,
    updatedAt: previous.updatedAt,
    extraUsage: previous.extraUsage,
    usageMetadata: { ...fresh.usageMetadata, readingAccount: account }
  }
}

import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../agent-accounts/host-system-default-usage'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import { rateLimitShowsRoom } from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import type { AccountCooldowns, AutomaticAccountSwitchProvider } from './host-owned-settings'

export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000
type CooldownSettings = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}
type UsageObs = AccountUsageObservations<ProviderRateLimits> | undefined

export const cutCooldownResetAt = (
  cut: { resetsAt?: number; turnEndedAt: number },
  now: number
): number =>
  cut.resetsAt !== undefined
    ? cut.resetsAt
    : Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS

const isActive = (u: number | undefined, now: number): u is number =>
  u !== undefined && Number.isFinite(u) && u > now
const fallbackStart = (u: number | undefined, fb: number | undefined) =>
  u !== undefined && Number.isFinite(u) && fb === u ? u - DEFAULT_ACCOUNT_COOLDOWN_MS : undefined

export const observedHostCooldownReading = (
  observations: UsageObs,
  provider: 'claude' | 'codex',
  key: string
): ProviderRateLimits | null =>
  observations
    ? getObservedAccountUsage(observations, {
        accountId: key === HOST_SYSTEM_DEFAULT_USAGE_IDS[provider] ? null : key,
        runtime: 'host',
        wslDistro: null
      })
    : null

export const readingProvesRecoveryAfter = (
  reading: ProviderRateLimits | null | undefined,
  since: number
): boolean => reading?.status === 'ok' && reading.updatedAt > since && rateLimitShowsRoom(reading)

export const createProviderRecoveryCheck =
  (
    provider: 'claude' | 'codex',
    obs: UsageObs,
    tracker?: (key: string, since: number) => boolean
  ) =>
  (key: string, since: number): boolean =>
    Boolean(tracker?.(key, since)) ||
    readingProvesRecoveryAfter(observedHostCooldownReading(obs, provider, key), since)

export const accountCooldownStands = (
  until: number | undefined,
  fallbackUntil: number | undefined,
  reading: ProviderRateLimits | null | undefined,
  now: number
): boolean => {
  const start = isActive(until, now) ? fallbackStart(until, fallbackUntil) : null
  return start !== null && (start === undefined || !readingProvesRecoveryAfter(reading, start))
}

export const cooldownHolds = (
  s: CooldownSettings,
  p: AutomaticAccountSwitchProvider,
  k: string,
  r: ProviderRateLimits | null | undefined,
  now: number
): boolean =>
  accountCooldownStands(s.accountCooldowns?.[p]?.[k], s.accountFallbackCooldowns?.[p]?.[k], r, now)

export const activeCooldownKeys = (
  s: CooldownSettings,
  p: AutomaticAccountSwitchProvider,
  observations: UsageObs | ((provider: 'claude' | 'codex') => UsageObs),
  now: number
): string[] => {
  const check =
    (p === 'claude' || p === 'codex') &&
    Object.keys(s.accountFallbackCooldowns?.[p] ?? {}).length > 0
  const obs = check
    ? typeof observations === 'function'
      ? observations(p)
      : observations
    : undefined
  return Object.entries(s.accountCooldowns?.[p] ?? {})
    .filter(
      ([k, u]) =>
        isActive(u, now) &&
        (!check || cooldownHolds(s, p, k, observedHostCooldownReading(obs, p, k), now))
    )
    .map(([k]) => k)
    .sort()
}

/** Provider resets replace guesses even when shorter; guesses never overwrite or mark a provider reset. */
export function applyManagedCooldownUpdates(
  settings: CooldownSettings,
  provider: AutomaticAccountSwitchProvider,
  explicit: Readonly<Record<string, number>>,
  guessed: Readonly<Record<string, number>>,
  now: number,
  alwaysReturn = false
): Required<CooldownSettings> | null {
  const marks = settings.accountFallbackCooldowns?.[provider] ?? {}
  const nextCooldowns: Record<string, number> = {}
  const nextMarks: Record<string, number> = {}
  for (const [k, u] of Object.entries(settings.accountCooldowns?.[provider] ?? {})) {
    if (isActive(u, now)) {
      nextCooldowns[k] = u
      if (marks[k] === u) {
        nextMarks[k] = u
      }
    }
  }
  let changed = alwaysReturn
  const apply = (updates: Readonly<Record<string, number>>, isGuess: boolean) => {
    for (const [k, u] of Object.entries(updates)) {
      if ((isGuess && k in explicit) || !isActive(u, now)) {
        continue
      }
      const prior = nextCooldowns[k]
      const priorGuess = prior !== undefined && nextMarks[k] === prior
      if (prior === undefined || (isGuess ? priorGuess && u > prior : priorGuess || u > prior)) {
        nextCooldowns[k] = u
        if (isGuess) {
          nextMarks[k] = u
        } else {
          delete nextMarks[k]
        }
        changed = true
      } else if (!isGuess && marks[k] !== undefined) {
        delete nextMarks[k]
        changed = true
      }
    }
  }
  apply(explicit, false)
  apply(guessed, true)
  return changed
    ? {
        accountCooldowns: { ...settings.accountCooldowns, [provider]: nextCooldowns },
        accountFallbackCooldowns: { ...settings.accountFallbackCooldowns, [provider]: nextMarks }
      }
    : null
}

function clearFallbackCooldownKeys(
  settings: CooldownSettings,
  provider: AutomaticAccountSwitchProvider,
  shouldClear: (key: string, start: number) => boolean
): Required<CooldownSettings> | null {
  const fallbacks = settings.accountFallbackCooldowns?.[provider]
  const cooldowns = settings.accountCooldowns?.[provider]
  if (!fallbacks || !cooldowns) {
    return null
  }
  let nextCooldowns: Record<string, number> | undefined
  let nextMarks: Record<string, number> | undefined
  for (const [k, fb] of Object.entries(fallbacks)) {
    const start = fallbackStart(cooldowns[k], fb)
    if (start !== undefined && shouldClear(k, start)) {
      nextCooldowns ??= { ...cooldowns }
      nextMarks ??= { ...fallbacks }
      delete nextCooldowns[k]
      delete nextMarks[k]
    }
  }
  return nextCooldowns && nextMarks
    ? {
        accountCooldowns: { ...settings.accountCooldowns, [provider]: nextCooldowns },
        accountFallbackCooldowns: { ...settings.accountFallbackCooldowns, [provider]: nextMarks }
      }
    : null
}

export const clearFallbackCooldownAfterSuccess = (
  s: CooldownSettings,
  p: AutomaticAccountSwitchProvider,
  key: string,
  at: number
): Required<CooldownSettings> | null =>
  clearFallbackCooldownKeys(s, p, (k, start) => k === key && at > start)

export const clearFallbackCooldownsAfterReadings = (
  s: CooldownSettings,
  p: 'claude' | 'codex',
  obs: UsageObs
): Required<CooldownSettings> | null =>
  obs
    ? clearFallbackCooldownKeys(s, p, (k, start) =>
        readingProvesRecoveryAfter(observedHostCooldownReading(obs, p, k), start)
      )
    : null

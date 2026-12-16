import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../agent-accounts/host-system-default-usage'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import { rateLimitShowsRoom } from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import type { AccountCooldowns, AutomaticAccountSwitchProvider as P } from './host-owned-settings'
export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000
type CooldownSettings = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}
type UsageObs = AccountUsageObservations<ProviderRateLimits> | undefined
type Reading = ProviderRateLimits | null | undefined
type MP = 'claude' | 'codex'
export const cutCooldownResetAt = (cut: { resetsAt?: number; turnEndedAt: number }, now: number) =>
  cut.resetsAt ?? Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
const isActive = (u: number | undefined, now: number): u is number =>
  u !== undefined && Number.isFinite(u) && u > now
const fallbackStart = (u: number | undefined, fb: number | undefined) =>
  u !== undefined && Number.isFinite(u) && fb === u ? u - DEFAULT_ACCOUNT_COOLDOWN_MS : undefined
const hostReading = (obs: UsageObs, p: MP, key: string) =>
  obs &&
  getObservedAccountUsage(obs, {
    accountId: key === HOST_SYSTEM_DEFAULT_USAGE_IDS[p] ? null : key,
    runtime: 'host',
    wslDistro: null
  })
const showsRoomAfter = (r: Reading, since: number) =>
  r?.status === 'ok' &&
  r.usageMetadata?.source !== 'live-session' &&
  r.updatedAt > since &&
  rateLimitShowsRoom(r)
export const createProviderRecoveryCheck =
  (p: MP, obs: UsageObs, tracker?: (key: string, since: number) => boolean) =>
  (key: string, since: number) =>
    Boolean(tracker?.(key, since)) || showsRoomAfter(hostReading(obs, p, key), since)

export const accountCooldownStands = (
  until: number | undefined,
  fb: number | undefined,
  r: Reading,
  now: number
) =>
  isActive(until, now) &&
  (fallbackStart(until, fb) === undefined ||
    !showsRoomAfter(r, until - DEFAULT_ACCOUNT_COOLDOWN_MS))
export const cooldownHolds = (s: CooldownSettings, p: P, k: string, r: Reading, now: number) =>
  accountCooldownStands(s.accountCooldowns?.[p]?.[k], s.accountFallbackCooldowns?.[p]?.[k], r, now)
export const hasActiveFallbackCooldown = (s: CooldownSettings, p: MP, now: number) =>
  Object.entries(s.accountFallbackCooldowns?.[p] ?? {}).some(
    ([k, u]) => isActive(u, now) && s.accountCooldowns?.[p]?.[k] === u
  )
type ObsArg = UsageObs | ((provider: MP) => UsageObs)
export const effectiveProviderCooldowns = (
  s: CooldownSettings,
  p: P,
  obsArg: ObsArg,
  now: number
) => {
  const raw = s.accountCooldowns?.[p]
  if (!raw || (p !== 'claude' && p !== 'codex') || !hasActiveFallbackCooldown(s, p, now)) {
    return raw
  }
  const obs = typeof obsArg === 'function' ? obsArg(p) : obsArg
  return Object.fromEntries(
    Object.entries(raw).filter(([k]) => cooldownHolds(s, p, k, hostReading(obs, p, k), now))
  )
}
export const activeCooldownKeys = (s: CooldownSettings, p: P, obsArg: ObsArg, now: number) =>
  Object.entries(effectiveProviderCooldowns(s, p, obsArg, now) ?? {})
    .filter(([, u]) => isActive(u, now))
    .map(([k]) => k)
    .sort()
const pack = (
  s: CooldownSettings,
  p: P,
  cd: Record<string, number>,
  fb: Record<string, number>
) => ({
  accountCooldowns: { ...s.accountCooldowns, [p]: cd },
  accountFallbackCooldowns: { ...s.accountFallbackCooldowns, [p]: fb }
})
/** Provider resets replace guesses even when shorter; guesses never overwrite or mark a provider reset. */
export function applyManagedCooldownUpdates(
  s: CooldownSettings,
  p: P,
  explicit: Readonly<Record<string, number>>,
  guessed: Readonly<Record<string, number>>,
  now: number,
  alwaysReturn = false
) {
  const marks = s.accountFallbackCooldowns?.[p] ?? {}
  const [nextC, nextM]: [Record<string, number>, Record<string, number>] = [{}, {}]
  for (const [k, u] of Object.entries(s.accountCooldowns?.[p] ?? {})) {
    if (isActive(u, now)) {
      nextC[k] = u
      if (marks[k] === u) {
        nextM[k] = u
      }
    }
  }
  let changed = alwaysReturn
  for (const [updates, isGuess] of [
    [explicit, false],
    [guessed, true]
  ] as const) {
    for (const [k, u] of Object.entries(updates)) {
      if ((isGuess && k in explicit) || !isActive(u, now)) {
        continue
      }
      const prior = nextC[k]
      const pg = prior !== undefined && nextM[k] === prior
      const replace = prior === undefined || (isGuess ? pg && u > prior : pg || u > prior)
      if (!replace && (isGuess || marks[k] === undefined)) {
        continue
      }
      if (replace) {
        nextC[k] = u
      }
      if (isGuess) {
        nextM[k] = u
      } else {
        delete nextM[k]
      }
      changed = true
    }
  }
  return changed ? pack(s, p, nextC, nextM) : null
}
function clearFallbackCooldownKeys(
  s: CooldownSettings,
  p: P,
  shouldClear: (key: string, start: number) => boolean
) {
  const [fb, cd] = [s.accountFallbackCooldowns?.[p], s.accountCooldowns?.[p]]
  if (!fb || !cd) {
    return null
  }
  let next: [Record<string, number>, Record<string, number>] | undefined
  for (const [k, u] of Object.entries(fb)) {
    const start = fallbackStart(cd[k], u)
    if (start !== undefined && shouldClear(k, start)) {
      next ??= [{ ...cd }, { ...fb }]
      delete next[0][k]
      delete next[1][k]
    }
  }
  return next ? pack(s, p, next[0], next[1]) : null
}

export const clearFallbackCooldownAfterSuccess = (
  s: CooldownSettings,
  p: P,
  k: string,
  at: number
) => clearFallbackCooldownKeys(s, p, (key, start) => key === k && at > start)
export const clearFallbackCooldownsAfterReadings = (s: CooldownSettings, p: MP, obs: UsageObs) =>
  obs
    ? clearFallbackCooldownKeys(s, p, (k, start) => showsRoomAfter(hostReading(obs, p, k), start))
    : null

import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../agent-accounts/host-system-default-usage'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import { rateLimitShowsRoom } from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import {
  restoreAutomaticAccountSwitchProviderMap,
  type AccountCooldowns,
  type AutomaticAccountSwitchProvider as P
} from './host-owned-settings'

export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000
type CooldownSettings = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}
type UsageObs = AccountUsageObservations<ProviderRateLimits> | undefined
type Reading = ProviderRateLimits | null | undefined
type MP = 'claude' | 'codex'

export const cutCooldownResetAt = (cut: { resetsAt?: number; turnEndedAt: number }, now: number) =>
  cut.resetsAt !== undefined
    ? cut.resetsAt
    : Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS

const isActive = (u: number | undefined, now: number): u is number =>
  u !== undefined && Number.isFinite(u) && u > now
const fallbackStart = (u: number | undefined, fb: number | undefined) =>
  u !== undefined && Number.isFinite(u) && fb === u ? u - DEFAULT_ACCOUNT_COOLDOWN_MS : undefined
const hostReading = (obs: UsageObs, p: MP, key: string) =>
  obs
    ? getObservedAccountUsage(obs, {
        accountId: key === HOST_SYSTEM_DEFAULT_USAGE_IDS[p] ? null : key,
        runtime: 'host',
        wslDistro: null
      })
    : null
// A live-session (statusline) reading stamps receipt time, not measurement
// time, so a delayed pre-stop receipt must not count as recovery evidence.
// Authoritative readings (oauth/cli/web, or unstamped older ones) still do,
// and successful-turn recovery stays a separate qualifying path.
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
) => {
  const start = isActive(until, now) ? fallbackStart(until, fb) : null
  return start !== null && (start === undefined || !showsRoomAfter(r, start))
}

export const cooldownHolds = (s: CooldownSettings, p: P, k: string, r: Reading, now: number) =>
  accountCooldownStands(s.accountCooldowns?.[p]?.[k], s.accountFallbackCooldowns?.[p]?.[k], r, now)

export const hasActiveFallbackCooldown = (s: CooldownSettings, p: MP, now: number): boolean =>
  Object.entries(s.accountFallbackCooldowns?.[p] ?? {}).some(
    ([k, u]) => isActive(u, now) && s.accountCooldowns?.[p]?.[k] === u
  )

export const activeCooldownKeys = (
  s: CooldownSettings,
  p: P,
  observations: UsageObs | ((provider: MP) => UsageObs),
  now: number
): string[] => {
  const check = (p === 'claude' || p === 'codex') && hasActiveFallbackCooldown(s, p, now)
  const obs = check
    ? typeof observations === 'function'
      ? observations(p)
      : observations
    : undefined
  return Object.entries(s.accountCooldowns?.[p] ?? {})
    .filter(
      ([k, u]) =>
        isActive(u, now) && (!check || cooldownHolds(s, p, k, hostReading(obs, p, k), now))
    )
    .map(([k]) => k)
    .sort()
}

const pack = (
  s: CooldownSettings,
  p: P,
  cd: Record<string, number>,
  fb: Record<string, number>
): Required<CooldownSettings> => ({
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
): Required<CooldownSettings> | null {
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
  const apply = (updates: Readonly<Record<string, number>>, isGuess: boolean) => {
    for (const [k, u] of Object.entries(updates)) {
      if ((isGuess && k in explicit) || !isActive(u, now)) {
        continue
      }
      const prior = nextC[k]
      const priorGuess = prior !== undefined && nextM[k] === prior
      if (prior === undefined || (isGuess ? priorGuess && u > prior : priorGuess || u > prior)) {
        nextC[k] = u
        if (isGuess) {
          nextM[k] = u
        } else {
          delete nextM[k]
        }
        changed = true
      } else if (!isGuess && marks[k] !== undefined) {
        delete nextM[k]
        changed = true
      }
    }
  }
  apply(explicit, false)
  apply(guessed, true)
  return changed ? pack(s, p, nextC, nextM) : null
}

function clearFallbackCooldownKeys(
  s: CooldownSettings,
  p: P,
  shouldClear: (key: string, start: number) => boolean
): Required<CooldownSettings> | null {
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
  key: string,
  at: number
) => clearFallbackCooldownKeys(s, p, (k, start) => k === key && at > start)

export const clearFallbackCooldownsAfterReadings = (s: CooldownSettings, p: MP, obs: UsageObs) =>
  obs
    ? clearFallbackCooldownKeys(s, p, (k, start) => showsRoomAfter(hostReading(obs, p, k), start))
    : null

export const restoreFallbackCooldownPatch = (
  latest: Pick<CooldownSettings, 'accountFallbackCooldowns'>,
  before: Pick<CooldownSettings, 'accountFallbackCooldowns'>,
  recorded: Pick<CooldownSettings, 'accountFallbackCooldowns'>,
  p: P
) =>
  recorded.accountFallbackCooldowns?.[p] !== undefined &&
  latest.accountFallbackCooldowns?.[p] === recorded.accountFallbackCooldowns[p]
    ? {
        accountFallbackCooldowns: restoreAutomaticAccountSwitchProviderMap(
          latest.accountFallbackCooldowns,
          p,
          before.accountFallbackCooldowns?.[p]
        )
      }
    : undefined

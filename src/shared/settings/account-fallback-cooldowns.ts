import * as cdCodec from '../agent-accounts/account-cooldown-codec'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../agent-accounts/host-system-default-usage'
import { demandReadingShowsRoom } from '../agent-accounts/next-account-in-order'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import { snapCodexWindowMinutes } from '../agent-usage/rate-limits/codex-window-minutes'
import * as rlWin from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import {
  usageResetTimes,
  withoutResetWindows
} from '../agent-usage/rate-limits/without-reset-windows'
import type { AccountCooldowns, AutomaticAccountSwitchProvider as P } from './host-owned-settings'
export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000
// Burst Antigravity refusals under 60 s share one save, so a reading must beat the whole window.
const AGY_REFUSAL_COALESCE_MS = 60_000
type CS = { accountCooldowns?: AccountCooldowns; accountFallbackCooldowns?: AccountCooldowns }
type UsageObs = AccountUsageObservations<ProviderRateLimits> | undefined
type Reading = ProviderRateLimits | null | undefined
type MP = 'claude' | 'codex'
type EP = MP | 'antigravity'
type AgyReading = { accountId: string; rateLimits: ProviderRateLimits | null }
export const cutCooldownResetAt = (cut: { resetsAt?: number; turnEndedAt: number }, now: number) =>
  cut.resetsAt ?? Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
const isActive = (u: number | undefined, now: number): u is number =>
  u !== undefined && Number.isFinite(u) && u > now
const SYS_ID: Partial<Record<P, string>> = HOST_SYSTEM_DEFAULT_USAGE_IDS
const hostKey = (p: P, k: string, d = decodeKey(p, k)) =>
  d?.payer.kind === 'managed' ? d.payer.id : d?.payer.kind === 'system' ? (SYS_ID[p] ?? k) : k
const hostReading = (obs: UsageObs, p: MP, k: string, h = hostKey(p, k)) =>
  obs &&
  getObservedAccountUsage(obs, {
    accountId: h === HOST_SYSTEM_DEFAULT_USAGE_IDS[p] ? null : h,
    runtime: 'host',
    wslDistro: null
  })
const isModelB = (b?: string) => b === 'c.fableWeekly' || b === 'c.ordinaryWeekly'
// Usage readings carry no Opus or Sonnet weekly meter, so nothing here shows room for 'c.ordinaryWeekly'.
const fin = (n?: number | null): n is number => typeof n === 'number' && Number.isFinite(n)
const winFor = (r: ProviderRateLimits, b: string) =>
  ({ 'c.fableWeekly': r.fableWeekly, 'c.5h': r.session, 'c.7d': r.weekly })[b]
const codexBucket = (b: string) =>
  b.startsWith('x.w.') ? `x.w.${snapCodexWindowMinutes(Number(b.slice(4)))}` : b
export const cooldownBucketWindow = (r: ProviderRateLimits, b: string) =>
  winFor(r, b) ??
  [r.session, r.weekly, r.monthly].find(
    (x) => x && codexBucket(`x.w.${x.windowMinutes}`) === codexBucket(b)
  )
const bucketRoom = (r: ProviderRateLimits, b?: string) => {
  const w = b ? cooldownBucketWindow(r, b) : null
  const ov = rlWin.overageCarriesTurns(r.extraUsage)
  return ov || (!b || b === 'all' ? rlWin.rateLimitShowsRoom(r) : (w?.usedPercent ?? 100) < 100)
}
const isRoomReadingAfter = (cur: Reading, since: number, b?: string) =>
  cur?.status === 'ok' &&
  cur.usageMetadata?.source !== 'live-session' &&
  cur.updatedAt > since &&
  bucketRoom(cur, b)
export const showsRoomAfter = (r: Reading, since: number, now: number, b?: string) =>
  isRoomReadingAfter(r && withoutResetWindows(r, now), since, b)
export const roomReadingAt = (obs: UsageObs, p: MP, key: string, since: number, now: number) => {
  const [d, r] = [decodeKey(p, key), hostReading(obs, p, key)]
  return showsRoomAfter(r, since, now, d?.bucket) ? r!.updatedAt : undefined
}
export const recoveryTrackerKey = (p: P, raw: string, b?: string, d = decodeKey(p, raw)) =>
  d ? (cdCodec.encodeAccountCooldownKey(p, d.payer, b ?? d.bucket) ?? raw) : raw
const rKey = recoveryTrackerKey
export const recoveryTrackerLookupKeys = (p: P, raw: string, d = decodeKey(p, raw)) => {
  const [ex, all, b] = [rKey(p, raw, undefined, d), rKey(p, raw, 'all', d), d?.bucket]
  return isModelB(b) || b === 'c.credits' || b === 'x.credits' || ex === all ? [ex] : [ex, all]
}
export const createProviderRecoveryCheck =
  (p: MP, obs: UsageObs, now: number, tr?: (key: string, since: number, now: number) => boolean) =>
  (raw: string, s: number, d = decodeKey(p, raw)) =>
    Boolean(
      tr?.(rKey(p, raw), s, now) || (d?.bucket === 'all' && tr?.(hostKey(p, raw, d), s, now))
    ) || roomReadingAt(obs, p, raw, s, now) !== undefined
const agyRoom = (r: ProviderRateLimits, now: number, b?: string) => {
  if (r.error !== null) {
    return false
  }
  const g = /^a\.(?:id\.)?(gemini|3p)(?:\.|$)/.exec(b ?? '')?.[1]
  const scopes = g === 'gemini' || g === '3p' ? ([g] as const) : (['gemini', '3p', 'all'] as const)
  return scopes.every((scope) => demandReadingShowsRoom(r, { provider: 'antigravity', scope }, now))
}
export function agyReadingAfter(s: CS, key: string) {
  const stamp = s.accountFallbackCooldowns?.antigravity?.[key]
  return fin(stamp) ? stamp - DEFAULT_ACCOUNT_COOLDOWN_MS + AGY_REFUSAL_COALESCE_MS : Infinity
}
export type LocalCooldown = { until: number; refusedAt: number }
/** A mark blocks until its end, or until a reading newer than the refusal shows room in its limit. */
export const cooldownHolds = (s: CS | LocalCooldown, p: P, k: string, r: Reading, now: number) => {
  const local = 'until' in s
  const cd = local ? s.until : s.accountCooldowns?.[p]?.[k]
  const fb = local ? undefined : s.accountFallbackCooldowns?.[p]?.[k]
  if (!isActive(cd, now)) {
    return false
  }
  const bucket = local ? k : decodeKey(p, k)?.bucket
  if (p === 'antigravity') {
    const after = local ? s.refusedAt + AGY_REFUSAL_COALESCE_MS : agyReadingAfter(s, k)
    return !fin(after) || !r || r.updatedAt <= after || !agyRoom(r, now, bucket)
  }
  // Marks saved by older versions have no refusal time, and every reading held is newer than those.
  const since = (fb ?? 0) - DEFAULT_ACCOUNT_COOLDOWN_MS
  // Paid usage says nothing about a dated limit without a meter, such as an Opus week.
  const unmetered = cd !== fb && r && bucket && bucket !== 'all' && !cooldownBucketWindow(r, bucket)
  return Boolean(unmetered) || !showsRoomAfter(r, since, now, bucket)
}
export const hasActiveFallbackCooldown = (s: CS, p: MP, now: number) =>
  Object.entries(s.accountFallbackCooldowns?.[p] ?? {}).some(
    ([k, u]) => isActive(u, now) && s.accountCooldowns?.[p]?.[k] === u
  )
type CM = Record<string, number>
type UsageSource = {
  cachedAccountUsage(p: MP, f?: boolean): UsageObs
  cachedAntigravityAccounts?(): readonly AgyReading[]
  cachedUsageRevision?(): number
}
type IndexedUsage = {
  service: UsageSource
  revision?: number
  observations: UsageObs
}
type ObsArg = UsageObs | UsageSource | readonly AgyReading[] | null | undefined
type Shared = { raw: CM; fb?: CM; rev?: number; at: number; until: number; cd: CM }
const shared = new WeakMap<object, Partial<Record<EP, Shared>>>()
const agyReadings = (source: ObsArg): ReadonlyMap<string, ProviderRateLimits> | undefined => {
  if (!source || source instanceof Map) {
    return source ?? undefined
  }
  const list = Array.isArray(source)
    ? source
    : 'cachedAntigravityAccounts' in source
      ? source.cachedAntigravityAccounts?.()
      : undefined
  if (!list?.length) {
    return undefined
  }
  const map = new Map<string, ProviderRateLimits>()
  for (const { accountId, rateLimits } of list) {
    const id = rateLimits && cdCodec.canonicalCooldownPayerId('antigravity', accountId)
    if (id && (map.get(id)?.updatedAt ?? -Infinity) < rateLimits.updatedAt) {
      map.set(id, rateLimits)
    }
  }
  return map
}
export const effectiveProviderCooldowns = (
  s: CS,
  p: P,
  source: ObsArg,
  now: number,
  indexed?: IndexedUsage
) => {
  const raw = s.accountCooldowns?.[p]
  if (!source || !raw || (p !== 'claude' && p !== 'codex' && p !== 'antigravity')) {
    return raw
  }
  const fb = s.accountFallbackCooldowns?.[p]
  const svc =
    source && typeof source === 'object' && 'cachedAccountUsage' in source ? source : undefined
  const rev = svc?.cachedUsageRevision?.()
  const hit = svc && shared.get(svc)?.[p]
  if (hit?.raw === raw && hit.fb === fb && hit.rev === rev && now >= hit.at && now < hit.until) {
    return hit.cd
  }
  const entries = Object.entries(raw)
  let until = now + 10_001
  let hasActive = false
  for (const [, u] of entries) {
    if (isActive(u, now)) {
      hasActive = true
      until = Math.min(until, u)
    }
  }
  const cache = (cd: CM, exp = until) => {
    if (svc && rev !== undefined) {
      shared.set(svc, { ...shared.get(svc), [p]: { raw, fb, rev, at: now, until: exp, cd } })
    }
    return cd
  }
  if (!hasActive) {
    return cache({}, Infinity)
  }
  const prebuilt =
    p !== 'antigravity' && svc && indexed && indexed.service === svc && indexed.revision === rev
      ? indexed.observations
      : undefined
  const obs =
    p === 'antigravity'
      ? agyReadings(source)
      : (prebuilt ??
        (svc ? svc.cachedAccountUsage(p, true) : source instanceof Map ? source : undefined))
  const cd = !obs?.size
    ? raw
    : Object.fromEntries(
        entries.filter(([k, markUntil]) => {
          const reading = p === 'antigravity' ? obs.get(hostKey(p, k)) : hostReading(obs, p, k)
          if (reading && isActive(markUntil, now)) {
            for (const resetAt of usageResetTimes(reading)) {
              if (fin(resetAt) && resetAt > now) {
                until = Math.min(until, resetAt)
              }
            }
          }
          return cooldownHolds(s, p, k, reading, now)
        })
      )
  return cache(cd)
}
export const activeCooldownKeys = (s: CS, p: P, obsArg: ObsArg, now: number) =>
  Object.entries(effectiveProviderCooldowns(s, p, obsArg, now) ?? {})
    .filter(([, u]) => isActive(u, now))
    .map(([k]) => k)
    .sort()
const pack = (s: CS, p: P, cd: Record<string, number>, fb: Record<string, number>) => ({
  accountCooldowns: { ...s.accountCooldowns, [p]: cd },
  accountFallbackCooldowns: { ...s.accountFallbackCooldowns, [p]: fb }
})
const [decodeKey, payerKey] = [cdCodec.decodeAccountCooldownKey, cdCodec.cooldownPayerMapKey]
const keySig = (p: P, k: string, d = decodeKey(p, k)) => d && `${payerKey(d.payer)}\0${d.bucket}`
/** Provider resets replace guesses even when shorter; guesses never overwrite or mark a provider reset. */
export function applyManagedCooldownUpdates(
  s: CS,
  p: P,
  { explicit, guessed, refusedAt }: cdCodec.CooldownUpdates,
  now: number,
  alwaysReturn = false
) {
  const marks = s.accountFallbackCooldowns?.[p] ?? {}
  const [nextC, nextM]: [Record<string, number>, Record<string, number>] = [{}, {}]
  for (const [k, u] of Object.entries(s.accountCooldowns?.[p] ?? {})) {
    if (isActive(u, now)) {
      nextC[k] = u
      if (marks[k] !== undefined) {
        nextM[k] = marks[k]
      }
    }
  }
  let aliases: Map<string | undefined, string[]> | undefined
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
      const wasGuess = nextM[k] === prior
      const replace =
        prior === undefined || (isGuess ? wasGuess && u > prior : wasGuess || u > prior)
      const end = replace ? u : prior
      const stamp = Math.max(nextM[k] ?? 0, refusedAt[k] + DEFAULT_ACCOUNT_COOLDOWN_MS)
      const mark = isGuess && wasGuess ? end : stamp === end ? stamp + 1 : stamp
      const agySoon =
        p === 'antigravity' && nextM[k] !== undefined && mark - nextM[k] < AGY_REFUSAL_COALESCE_MS
      if (prior === end && (nextM[k] === mark || agySoon)) {
        continue
      }
      const sig = keySig(p, k)
      aliases ??= Map.groupBy(Object.keys(nextC), (key) => keySig(p, key))
      const keys = sig ? aliases.get(sig) : undefined
      const eq = keys?.filter((ek) => ek !== k && Object.hasOwn(nextC, ek)) ?? []
      if (isGuess && eq.some((ek) => nextM[ek] !== nextC[ek] || nextC[ek] >= u)) {
        continue
      }
      eq.forEach(
        (ek) => nextM[ek] === nextC[ek] && (changed = delete nextC[ek] && delete nextM[ek])
      )
      if (sig && !keys?.includes(k)) {
        aliases.set(sig, [...(keys ?? []), k])
      }
      nextC[k] = end
      nextM[k] = mark
      changed = true
    }
  }
  return changed ? pack(s, p, nextC, nextM) : null
}
function clearFallbackCooldownKeys(
  s: CS,
  p: P,
  shouldClear: (key: string, start: number) => boolean
) {
  const [fb, cd] = [s.accountFallbackCooldowns?.[p], s.accountCooldowns?.[p]]
  if (!fb || !cd) {
    return null
  }
  let next: [Record<string, number>, Record<string, number>] | undefined
  for (const [k, u] of Object.entries(fb)) {
    if (Number.isFinite(u) && cd[k] === u && shouldClear(k, u - DEFAULT_ACCOUNT_COOLDOWN_MS)) {
      next ??= [{ ...cd }, { ...fb }]
      delete next[0][k]
      delete next[1][k]
    }
  }
  return next ? pack(s, p, next[0], next[1]) : null
}
export const clearFallbackCooldownAfterSuccess = (s: CS, p: P, k: string, at: number) => {
  const [src, target] = [decodeKey(p, k), hostKey(p, k)]
  return clearFallbackCooldownKeys(s, p, (key, t, d = decodeKey(p, key)) => {
    const ok = !isModelB(d?.bucket) || src?.bucket === d?.bucket
    return hostKey(p, key, d) === target && at > t && ok
  })
}
export const clearFallbackCooldownsAfterReadings = (
  s: CS,
  p: MP,
  obs: UsageObs,
  now: number,
  onCleared?: (key: string, at: number) => void
) =>
  obs
    ? clearFallbackCooldownKeys(s, p, (k, start) => {
        const [d, raw] = [decodeKey(p, k), hostReading(obs, p, k)]
        const cur = raw && withoutResetWindows(raw, now)
        const ok = isRoomReadingAfter(cur, start, d?.bucket)
        if (ok && onCleared) {
          onCleared(rKey(p, k), cur!.updatedAt)
          const all = d?.bucket !== 'all' && rlWin.rateLimitShowsRoom(cur!)
          return (all && onCleared(rKey(p, k, 'all'), cur!.updatedAt), true)
        }
        return Boolean(ok)
      })
    : null

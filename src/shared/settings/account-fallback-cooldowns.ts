import * as cdCodec from '../agent-accounts/account-cooldown-codec'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../agent-accounts/host-system-default-usage'
import { WEEKLY_WINDOW_MINUTES } from '../agent-usage/display/usage-provider-windows'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import * as rlWin from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../agent-usage/rate-limits/without-reset-windows'
import type { AccountCooldowns, AutomaticAccountSwitchProvider as P } from './host-owned-settings'
export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000
const MARGIN_MS = 10 * 60_000
type CS = { accountCooldowns?: AccountCooldowns; accountFallbackCooldowns?: AccountCooldowns }
type UsageObs = AccountUsageObservations<ProviderRateLimits> | undefined
type Reading = ProviderRateLimits | null | undefined
type MP = 'claude' | 'codex'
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
export const cooldownBucketWindow = (r: ProviderRateLimits, b: string) =>
  winFor(r, b) ?? [r.session, r.weekly, r.monthly].find((x) => x && `x.w.${x.windowMinutes}` === b)
const bucketRoom = (r: ProviderRateLimits, b?: string) => {
  const w = b ? cooldownBucketWindow(r, b) : null
  const ov = rlWin.overageCarriesTurns(r.extraUsage)
  return ov || (!b || b === 'all' ? rlWin.rateLimitShowsRoom(r) : (w?.usedPercent ?? 100) < 100)
}
const winOk = (w: ProviderRateLimits['session'] | undefined, u: number, now: number) =>
  Boolean(w && w.usedPercent < 100 && fin(w.resetsAt) && w.resetsAt > Math.max(now, u + MARGIN_MS))
// A missing meter cannot rule out a refusal within its window.
const codexWindows = (r: ProviderRateLimits, end: number) =>
  [
    [r.session, end - DEFAULT_ACCOUNT_COOLDOWN_MS],
    [r.weekly, end - WEEKLY_WINDOW_MINUTES * 60_000],
    [r.monthly, r.monthly ? end - r.monthly.windowMinutes * 60_000 : Infinity]
  ] as const
const isRenewed = (p: MP, b: string | undefined, u: number, r: Reading, now: number) => {
  const ok = b && r?.status === 'ok' && r.provider === p && r.usageMetadata?.readingAccount
  if (!ok || r.usageMetadata?.source === 'live-session') {
    return false
  }
  if (b !== 'all') {
    return winOk(cooldownBucketWindow(r, b) ?? null, u, now)
  }
  const windows = p === 'codex' ? codexWindows(r, u - MARGIN_MS).filter(([, at]) => at <= now) : []
  return windows.length > 0 && windows.every(([w]) => winOk(w, u, now))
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
export const accountCooldownStands = (
  u: number | undefined,
  fb: number | undefined,
  r: Reading,
  now: number,
  p: P,
  b?: string
) =>
  isActive(u, now) &&
  (fb === u
    ? !showsRoomAfter(r, u - DEFAULT_ACCOUNT_COOLDOWN_MS, now, b)
    : (p !== 'claude' && p !== 'codex') || !isRenewed(p, b, u, r, now))
export const cooldownHolds = (s: CS, p: P, k: string, r: Reading, now: number) => {
  const [cd, fb] = [s.accountCooldowns?.[p]?.[k], s.accountFallbackCooldowns?.[p]?.[k]]
  return accountCooldownStands(cd, fb, r, now, p, decodeKey(p, k)?.bucket)
}
export const hasActiveFallbackCooldown = (s: CS, p: MP, now: number) =>
  Object.entries(s.accountFallbackCooldowns?.[p] ?? {}).some(
    ([k, u]) => isActive(u, now) && s.accountCooldowns?.[p]?.[k] === u
  )
type CM = Record<string, number>
type UsageSource = {
  cachedAccountUsage(p: MP, f?: boolean): UsageObs
  cachedUsageRevision?(): number
}
type IndexedUsage = {
  service: UsageSource
  revision?: number
  observations: UsageObs
}
type ObsArg = UsageObs | UsageSource | null
type Shared = { raw: CM; fb?: CM; rev?: number; at: number; until: number; cd: CM }
const shared = new WeakMap<object, Partial<Record<MP, Shared>>>()
export const effectiveProviderCooldowns = (
  s: CS,
  p: P,
  source: ObsArg,
  now: number,
  indexed?: IndexedUsage
) => {
  const raw = s.accountCooldowns?.[p]
  if (!raw || (p !== 'claude' && p !== 'codex')) {
    return raw
  }
  const fb = s.accountFallbackCooldowns?.[p]
  const svc = source && 'cachedAccountUsage' in source ? source : undefined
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
  if (!hasActive) {
    return raw
  }
  const prebuilt =
    svc && indexed && indexed.service === svc && indexed.revision === rev
      ? indexed.observations
      : undefined
  const obs =
    prebuilt ??
    (source && 'cachedAccountUsage' in source
      ? source.cachedAccountUsage(p, true)
      : (source ?? undefined))
  const cd = !obs?.size
    ? raw
    : Object.fromEntries(
        entries.filter(([k, markUntil]) => {
          const reading = hostReading(obs, p, k)
          if (reading && isActive(markUntil, now)) {
            if (fb?.[k] === markUntil) {
              const { session, weekly, monthly, fableWeekly } = reading
              for (const w of [session, weekly, monthly, fableWeekly]) {
                if (fin(w?.resetsAt) && w.resetsAt > now) {
                  until = Math.min(until, w.resetsAt)
                }
              }
            } else if (p === 'codex' && decodeKey(p, k)?.bucket === 'all') {
              for (const [, at] of codexWindows(reading, markUntil - MARGIN_MS)) {
                if (at > now) {
                  until = Math.min(until, at)
                }
              }
            }
          }
          return cooldownHolds(s, p, k, reading, now)
        })
      )
  if (svc && rev !== undefined) {
    shared.set(svc, { ...shared.get(svc), [p]: { raw, fb, rev, at: now, until, cd } })
  }
  return cd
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
      const sig = keySig(p, k)
      const eq = sig ? Object.keys(nextC).filter((ek) => ek !== k && keySig(p, ek) === sig) : []
      if (isGuess && eq.some((ek) => nextM[ek] !== nextC[ek] || nextC[ek] >= u)) {
        continue
      }
      eq.forEach(
        (ek) => nextM[ek] === nextC[ek] && (changed = delete nextC[ek] && delete nextM[ek])
      )
      const prior = nextC[k]
      const pg = prior !== undefined && nextM[k] === prior
      const rep = prior === undefined || (isGuess ? pg && u > prior : pg || u > prior)
      if (!rep && (isGuess || marks[k] === undefined)) {
        continue
      }
      if (rep) {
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

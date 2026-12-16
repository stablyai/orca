import { rateLimitShowsRoom } from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import type { AccountCooldowns, AutomaticAccountSwitchProvider } from './host-owned-settings'

export const DEFAULT_ACCOUNT_COOLDOWN_MS = 5 * 60 * 60 * 1000

/** When a cut's account frees up: the provider's reset, or a guess of the default length. */
export function cutCooldownResetAt(
  cut: { resetsAt?: number; turnEndedAt: number },
  now: number
): number {
  return cut.resetsAt !== undefined
    ? cut.resetsAt
    : Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
}

type FallbackCooldownSettings = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}

/** When a guessed cooldown began: only while the stored mark is the guess itself, since a later
 *  provider reset for the same account replaces it. */
function fallbackCooldownStart(
  until: number | undefined,
  fallbackUntil: number | undefined
): number | undefined {
  return until !== undefined && Number.isFinite(until) && fallbackUntil === until
    ? until - DEFAULT_ACCOUNT_COOLDOWN_MS
    : undefined
}

/** Whether an account's cooldown still holds it out at `now`. One Orca guessed because the limit
 *  named no reset ends early once a reading taken after it began shows room. */
export function accountCooldownStands(
  until: number | undefined,
  fallbackUntil: number | undefined,
  reading: ProviderRateLimits | null | undefined,
  now: number
): boolean {
  if (until === undefined || !Number.isFinite(until) || until <= now) {
    return false
  }
  const start = fallbackCooldownStart(until, fallbackUntil)
  return !(
    start !== undefined &&
    reading?.status === 'ok' &&
    reading.updatedAt > start &&
    rateLimitShowsRoom(reading)
  )
}

/** `accountCooldownStands` for the cooldown `settings` hold on `key`. */
export function cooldownHolds(
  settings: FallbackCooldownSettings,
  provider: AutomaticAccountSwitchProvider,
  key: string,
  reading: ProviderRateLimits | null | undefined,
  now: number
): boolean {
  const until = settings.accountCooldowns?.[provider]?.[key]
  return accountCooldownStands(
    until,
    settings.accountFallbackCooldowns?.[provider]?.[key],
    reading,
    now
  )
}

/** The provider's guess marks after a switch wrote `cooldowns`: `key` is marked when its cooldown is
 *  `guessedUntil`, unmarked after a provider reset, and marks no longer matching their cooldown are
 *  dropped. */
export function nextFallbackCooldownMarks(
  settings: FallbackCooldownSettings,
  provider: AutomaticAccountSwitchProvider,
  cooldowns: Readonly<Record<string, number>> | undefined,
  key: string | undefined,
  guessedUntil: number | undefined
): AccountCooldowns {
  const marks: Record<string, number> = {}
  for (const [k, until] of Object.entries(settings.accountFallbackCooldowns?.[provider] ?? {})) {
    if (cooldowns?.[k] === until) {
      marks[k] = until
    }
  }
  if (key !== undefined) {
    if (guessedUntil !== undefined && cooldowns?.[key] === guessedUntil) {
      marks[key] = guessedUntil
    } else if (guessedUntil === undefined) {
      // Why: a shorter guess that left a longer guessed cooldown standing keeps that one's mark.
      delete marks[key]
    }
  }
  return { ...settings.accountFallbackCooldowns, [provider]: marks }
}

/** Clears a guessed cooldown once a turn on that account succeeded after it began; null otherwise. */
export function clearFallbackCooldownAfterSuccess(
  settings: FallbackCooldownSettings,
  provider: AutomaticAccountSwitchProvider,
  key: string,
  succeededAt: number
): Required<FallbackCooldownSettings> | null {
  const cooldowns = settings.accountCooldowns?.[provider]
  const fallbacks = settings.accountFallbackCooldowns?.[provider]
  const start = fallbackCooldownStart(cooldowns?.[key], fallbacks?.[key])
  if (start === undefined || succeededAt <= start) {
    return null
  }
  const { [key]: _cooldown, ...restCooldowns } = cooldowns ?? {}
  const { [key]: _mark, ...restMarks } = fallbacks ?? {}
  return {
    accountCooldowns: { ...settings.accountCooldowns, [provider]: restCooldowns },
    accountFallbackCooldowns: { ...settings.accountFallbackCooldowns, [provider]: restMarks }
  }
}

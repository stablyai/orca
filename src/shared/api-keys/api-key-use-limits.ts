/**
 * What an agent may do with a key even when it may use it: which HTTP methods, and how many uses a
 * day before a person is asked again. Shared by main (the authority) and Settings (the form and the
 * count it shows).
 *
 * Saved shape on each entry, inside the sealed index (see api-keys-types.ts):
 * - `allowedMethods`: the methods `orca http --key` may send. Missing or unreadable on an older file
 *   reads as {@link API_KEY_DEFAULT_METHODS}; a method off the list is refused before anyone is asked.
 * - `dailyLimit`: uses a day under an `allow` rule before each further use that day asks a person.
 *   `null` is no limit. Missing or unreadable reads as {@link API_KEY_DEFAULT_DAILY_LIMIT}.
 * - `usage`: `{ day, count }`, uses on the user's local day `YYYY-MM-DD`. Another day reads as 0.
 *   Missing reads as no use yet. It sits next to `lastUsedAt`, so counting never opens the audit log.
 */

/** Every method `orca http --key` knows. */
export const API_KEY_HTTP_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS'
] as const

export type ApiKeyHttpMethod = (typeof API_KEY_HTTP_METHODS)[number]

/** A new key, and a key saved before methods were a setting: reads and creates, nothing that edits or deletes. */
export const API_KEY_DEFAULT_METHODS: readonly ApiKeyHttpMethod[] = ['GET', 'HEAD', 'POST']

export const API_KEY_DEFAULT_DAILY_LIMIT = 100
export const API_KEY_DAILY_LIMIT_MAX = 1_000_000

export type ApiKeyDayUsage = { day: string; count: number }

export function isApiKeyHttpMethod(value: string): value is ApiKeyHttpMethod {
  return API_KEY_HTTP_METHODS.some((method) => method === value)
}

/** Known methods in the fixed order, once each; null when `value` is not a list of method names. */
export function readApiKeyMethods(value: unknown): ApiKeyHttpMethod[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    return null
  }
  const named = new Set(value.map((item: string) => item.toUpperCase()))
  if (![...named].every(isApiKeyHttpMethod)) {
    return null
  }
  return API_KEY_HTTP_METHODS.filter((method) => named.has(method))
}

export function isApiKeyDailyLimit(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= API_KEY_DAILY_LIMIT_MAX)
  )
}

/** The user's local date, `YYYY-MM-DD`: a day's count starts over at their midnight. */
export function apiKeyLocalDay(at: number): string {
  const date = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function apiKeyUsesToday(usage: ApiKeyDayUsage | null | undefined, now: number): number {
  return usage && usage.day === apiKeyLocalDay(now) ? usage.count : 0
}

export function readApiKeyDayUsage(value: unknown): ApiKeyDayUsage | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const raw: Record<string, unknown> = { ...value }
  const { day, count } = raw
  return typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    typeof count === 'number' &&
    Number.isInteger(count) &&
    count >= 0
    ? { day, count }
    : null
}

/**
 * Whether `next` lets an agent do more than `current` without a person: a method added, or a higher
 * or no daily limit. Narrowing never needs the owner's check.
 */
export function apiKeyLimitsWidened(
  current: { allowedMethods: readonly ApiKeyHttpMethod[]; dailyLimit: number | null },
  next: { allowedMethods: readonly ApiKeyHttpMethod[]; dailyLimit: number | null }
): boolean {
  if (next.allowedMethods.some((method) => !current.allowedMethods.includes(method))) {
    return true
  }
  if (current.dailyLimit === null) {
    return false
  }
  return next.dailyLimit === null || next.dailyLimit > current.dailyLimit
}

import type { ModelUsageWindow } from '../agent-session/options/model-fallback/chat-model-fallback'

/** A cooldown from a usage-limit cut at `at`. With `window`, the wall was that model's own window:
 *  only chats on that model wait. A bare number is the older form: every chat waits, to its end. */
export type AccountCooldownRecord = { until: number; at: number; window?: ModelUsageWindow }
export type AccountCooldown = number | AccountCooldownRecord
/** The cut's time and, for a wall on one model's own window, that window. */
export type AccountCooldownCut = { at: number; window?: ModelUsageWindow }

/** When a saved cooldown ends; 0 for none or an unreadable value. */
export function accountCooldownUntil(entry: unknown): number {
  const until =
    typeof entry === 'object' && entry !== null ? (entry as { until?: unknown }).until : entry
  return typeof until === 'number' && Number.isFinite(until) ? until : 0
}

/** Each saved cooldown's end, for readers that hold every model back (the older behavior). */
export function accountCooldownUntils(
  cooldowns: Readonly<Record<string, AccountCooldown>> | undefined
): Record<string, number> | undefined {
  return cooldowns
    ? Object.fromEntries(Object.entries(cooldowns).map(([k, v]) => [k, accountCooldownUntil(v)]))
    : undefined
}

/** One login's cooldown after another cut ending at `until`. */
export function mergeCooldown(
  prior: AccountCooldown | undefined,
  until: number,
  cut: AccountCooldownCut | undefined
): AccountCooldown {
  const end = Math.max(accountCooldownUntil(prior), until)
  if (!cut) {
    return end
  }
  // A narrower wall never narrows a wider one: a shared or older-form cooldown stays shared.
  const priorRecord = typeof prior === 'object' ? prior : undefined
  const window =
    prior === undefined || priorRecord?.window === cut.window ? cut.window : undefined
  if (prior !== undefined && !priorRecord) {
    return end
  }
  return {
    until: end,
    at: Math.max(cut.at, priorRecord?.at ?? 0),
    ...(window ? { window } : {})
  }
}

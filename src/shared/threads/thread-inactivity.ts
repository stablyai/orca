const DAY_MS = 24 * 60 * 60 * 1000

export const DEFAULT_THREAD_DONE_AFTER_DAYS = 7
export const MIN_THREAD_DONE_AFTER_DAYS = 1
export const MAX_THREAD_DONE_AFTER_DAYS = 365

export type ThreadInactivitySettings = {
  /** Days without activity after which a thread counts as done. */
  threadDoneAfterDays?: number
}

/** Whole days in range; a missing or malformed value falls back to the default. */
export function getEffectiveThreadDoneAfterDays(days: unknown): number {
  if (typeof days !== 'number' || !Number.isFinite(days)) {
    return DEFAULT_THREAD_DONE_AFTER_DAYS
  }
  return Math.min(
    MAX_THREAD_DONE_AFTER_DAYS,
    Math.max(MIN_THREAD_DONE_AFTER_DAYS, Math.round(days))
  )
}

export function threadDoneAfterMs(settings: ThreadInactivitySettings | null | undefined): number {
  return getEffectiveThreadDoneAfterDays(settings?.threadDoneAfterDays) * DAY_MS
}

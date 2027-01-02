export const MEDIA_PAUSE_START_DELAY_MAX_MS = 3_000
export const MEDIA_PAUSE_RESUME_DELAY_MAX_MS = 5_000

/** A saved delay clamped to 0..maxMs; anything unusable is 0. */
export function mediaPauseDelayMs(saved: number | undefined, maxMs: number): number {
  return typeof saved === 'number' && Number.isFinite(saved)
    ? Math.round(Math.min(maxMs, Math.max(0, saved)))
    : 0
}

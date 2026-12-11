import type { RateLimitWindow } from '../rate-limits/rate-limit-types'

// Why 99.5: providers round, and a window reported at 99.6% already refuses requests.
export const EXHAUSTED_USED_PERCENT = 99.5

export function isExhaustedWindow(window: RateLimitWindow | null | undefined): boolean {
  return (
    window != null &&
    Number.isFinite(window.usedPercent) &&
    window.usedPercent >= EXHAUSTED_USED_PERCENT
  )
}

/**
 * The exhausted window that frees the account last, or null when none is spent.
 * Why: limits stack, so a spent weekly window blocks a fresh 5h window until the weekly one resets.
 */
export function getBlockingUsageWindow<T extends RateLimitWindow>(
  windows: readonly (T | null | undefined)[]
): T | null {
  let blocking: T | null = null
  for (const window of windows) {
    if (!window || !isExhaustedWindow(window)) {
      continue
    }
    if (!blocking || (window.resetsAt ?? Infinity) > (blocking.resetsAt ?? Infinity)) {
      blocking = window
    }
  }
  return blocking
}

/** A window's usable share is 0 while any sibling it stacks with is spent. */
export function getEffectiveUsedPercent(
  window: RateLimitWindow,
  siblings: readonly (RateLimitWindow | null | undefined)[]
): number {
  return getBlockingUsageWindow(siblings) ? 100 : window.usedPercent
}

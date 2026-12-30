import { clampUsedPercent } from './usage-percentage-display'
import { validResetAt } from '../rate-limits/rate-limit-reset-format'
import type { RateLimitWindow } from '../rate-limits/rate-limit-types'

/** Among spent windows, the one whose reset truly frees the account last. */
export function latestExhaustedResetWindow(
  windows: readonly (RateLimitWindow | null | undefined)[]
): RateLimitWindow | null {
  let latest: RateLimitWindow | null = null
  let latestAt: number | null = null
  for (const window of windows) {
    if (!window || clampUsedPercent(window.usedPercent) < 100) {
      continue
    }
    const at = validResetAt(window.resetsAt)
    if (at !== null && (latestAt === null || at > latestAt)) {
      latest = window
      latestAt = at
    }
  }
  return latest
}

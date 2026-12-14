import type { HostPtyHealth } from './process-stats-types'

export type PtyHeadroomState = 'ok' | 'warning' | 'critical' | 'unknown'

export type PtyHeadroom = {
  state: PtyHeadroomState
  /** limit - used, floored at 0; null when either side is unknown. */
  free: number | null
}

/** Warn below 10% headroom; critical at a handful of slots, where one more spawn burst exhausts the pool. */
const WARNING_HEADROOM_FRACTION = 0.1
const CRITICAL_FREE_SLOTS = 5

export function readPtyHeadroom(health: HostPtyHealth | null | undefined): PtyHeadroom {
  const limit = health?.limit
  const used = health?.used
  if (
    typeof limit !== 'number' ||
    typeof used !== 'number' ||
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(used) ||
    limit <= 0 ||
    used < 0
  ) {
    return { state: 'unknown', free: null }
  }
  const free = Math.max(0, limit - used)
  if (free <= CRITICAL_FREE_SLOTS) {
    return { state: 'critical', free }
  }
  if (free < limit * WARNING_HEADROOM_FRACTION) {
    return { state: 'warning', free }
  }
  return { state: 'ok', free }
}

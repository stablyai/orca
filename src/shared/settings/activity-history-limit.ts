// Configurable render limit for historical/archived entries in the Activity sidebar.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT = 25
export const MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT = 5
export const MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT = 200

export type ActivityHistorySettings = {
  /** Maximum historical/archived one-time wait entries rendered at once in the Activity sidebar. */
  activitySidebarHistoryLimit?: number
}

export const ActivitySidebarHistoryLimitSchema = lazyZodSchema(() =>
  z.number().int().min(MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT).max(MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT)
)

/** Clamps positive finite values to valid bounds and falls back to the default for invalid inputs. */
export function resolveActivitySidebarHistoryLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT
  }
  const rounded = Math.trunc(value)
  if (rounded < MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT) {
    return MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT
  }
  if (rounded > MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT) {
    return MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT
  }
  return rounded
}

type CappedActivityHistoryRows<T> = {
  visible: readonly T[]
  hiddenCount: number
  totalCount: number
  limit: number
}

/** Bounds rendered historical rows without affecting live pending waits, running jobs, or recurring schedules. */
export function capActivityHistoryRows<T>(
  rows: readonly T[],
  configuredLimit: unknown,
  extraVisible = 0
): CappedActivityHistoryRows<T> {
  const limit = resolveActivitySidebarHistoryLimit(configuredLimit)
  const extra =
    typeof extraVisible === 'number' && Number.isFinite(extraVisible) && extraVisible > 0
      ? Math.trunc(extraVisible)
      : 0
  const cap = limit + extra
  const visible = rows.length <= cap ? rows : rows.slice(0, cap)
  return {
    visible,
    hiddenCount: Math.max(0, rows.length - visible.length),
    totalCount: rows.length,
    limit
  }
}

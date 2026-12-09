export const INACTIVE_WORKSPACE_DAY_CHOICES = [1, 3, 7, 14, 30] as const

export type InactiveWorkspaceDays = (typeof INACTIVE_WORKSPACE_DAY_CHOICES)[number]

export const DEFAULT_INACTIVE_WORKSPACE_DAYS: InactiveWorkspaceDays = 7

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** A saved day count outside the listed choices reads as the default. */
export function normalizeInactiveWorkspaceDays(value: unknown): InactiveWorkspaceDays {
  return (
    INACTIVE_WORKSPACE_DAY_CHOICES.find((choice) => choice === value) ??
    DEFAULT_INACTIVE_WORKSPACE_DAYS
  )
}

/** Moves hourly so visibility caches survive between steps; 0 while the filter is off. */
export function inactiveWorkspaceClock(enabled: boolean, now: number): number {
  return enabled ? Math.floor(now / HOUR_MS) * HOUR_MS : 0
}

function knownTime(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Null when the time is unknown or the workspace is in use; null keeps a row visible. */
export function workspaceIdleMs(input: {
  lastActiveAt: number | null | undefined
  /** This client's last visit, which counts as activity. */
  lastVisitedAt?: number | null
  inUse: boolean
  now: number
}): number | null {
  const activeAt = knownTime(input.lastActiveAt)
  // Unknown activity (older hosts omit it) keeps the row even when a visit is known.
  if (input.inUse || activeAt === 0) {
    return null
  }
  return Math.max(0, input.now - Math.max(activeAt, knownTime(input.lastVisitedAt)))
}

export function isIdleLongerThan(idleMs: number | null, days: number): boolean {
  return idleMs !== null && idleMs > days * DAY_MS
}

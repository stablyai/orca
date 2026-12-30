// Share native/WSL/SSH/renderer entry caps: enormous unignored folders otherwise freeze projections; capped views show too many changes.
export const DEFAULT_GIT_STATUS_LIMIT = 5_000

// Older hosts omit statusLimit and may append index rows beyond their default.
export const LEGACY_GIT_STATUS_LIMIT = 1_000

export function resolveGitStatusLimit(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_GIT_STATUS_LIMIT
}

export function capGitStatusEntries<T>(
  entries: T[],
  limit: number,
  previous: { didHitLimit?: boolean; statusLimit?: number; statusLength?: number } = {}
): { entries: T[]; didHitLimit?: true; statusLimit?: number; statusLength?: number } {
  const exceededLimit = limit > 0 && entries.length > limit
  if (!exceededLimit && previous.didHitLimit !== true) {
    return { entries }
  }
  return {
    entries: exceededLimit ? entries.slice(0, limit) : entries,
    didHitLimit: true,
    statusLimit: exceededLimit ? limit : (previous.statusLimit ?? limit),
    statusLength: Math.max(previous.statusLength ?? 0, entries.length)
  }
}

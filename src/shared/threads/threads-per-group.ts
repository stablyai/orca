export const DEFAULT_THREADS_PER_GROUP = 6
export const MIN_THREADS_PER_GROUP = 1
export const MAX_THREADS_PER_GROUP = 100

export type ThreadsPerGroupSettings = {
  /** Threads a group lists before "Show more". */
  threadsPerGroup?: number
}

/** A whole number in range; a missing or malformed value falls back to the default. */
export function getEffectiveThreadsPerGroup(count: unknown): number {
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    return DEFAULT_THREADS_PER_GROUP
  }
  return Math.min(MAX_THREADS_PER_GROUP, Math.max(MIN_THREADS_PER_GROUP, Math.round(count)))
}

// What a device has once sent its own Activity marks to. Until then a host lacking one of its marks may simply
// never have had it (a device that was off, or marks from before the host kept them); afterwards it was deleted.

const MAX_SEEDS = 1000

/** A bot's seed key (its `botRefKey`), or a paired host's for its panes' marks. */
export function activityMarkSeedKey(kind: 'bot' | 'host', id: string): string {
  return `${kind}:${id}`
}

/** `current` with `added` (unvalidated persisted input) in, unchanged when nothing new; bounded, oldest dropped. */
export function withActivityMarkSeeds(
  current: readonly string[],
  added: unknown
): readonly string[] {
  if (!Array.isArray(added)) {
    return current
  }
  const fresh = added.filter(
    (key): key is string => typeof key === 'string' && key.length > 0 && !current.includes(key)
  )
  if (fresh.length === 0) {
    return current
  }
  return [...current, ...new Set(fresh)].slice(-MAX_SEEDS)
}

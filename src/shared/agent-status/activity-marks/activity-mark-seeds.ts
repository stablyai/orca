// What a device has once sent its own Activity marks to. Until then a host lacking one of its marks may simply
// never have had it (a device that was off, or marks from before the host kept them); afterwards it was deleted.
import { isTeammateViewActivityMarkSeed } from '../../workspace/identity/teammate-view-owner-name'

const MAX_SEEDS = 1000

/** A bot's seed key (its `botRefKey`), or a paired host's for its panes' marks. */
export function activityMarkSeedKey(kind: 'bot' | 'host', id: string): string {
  return `${kind}:${id}`
}

/** Strips leaked `host:teammate-view:...` seeds; returns the same array when none are present. */
export function withoutTeammateViewActivityMarkSeeds(
  seeds: readonly string[] | undefined
): readonly string[] | undefined {
  if (!Array.isArray(seeds) || !seeds.some(isTeammateViewActivityMarkSeed)) {
    return seeds
  }
  return seeds.filter((seed) => !isTeammateViewActivityMarkSeed(seed))
}

/** `current` with `added` (unvalidated persisted input) in, unchanged when nothing new; bounded, oldest dropped. */
export function withActivityMarkSeeds(
  current: readonly string[],
  added: unknown
): readonly string[] {
  const base = withoutTeammateViewActivityMarkSeeds(current) ?? current
  if (!Array.isArray(added)) {
    return base
  }
  const fresh = added.filter(
    (key): key is string =>
      typeof key === 'string' &&
      key.length > 0 &&
      !isTeammateViewActivityMarkSeed(key) &&
      !base.includes(key)
  )
  if (fresh.length === 0) {
    return base
  }
  return [...base, ...new Set(fresh)].slice(-MAX_SEEDS)
}

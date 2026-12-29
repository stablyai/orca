// The per-surface ordered entry log the native queues keep beside their pending queues: every
// message the session fed, in transcript order, with the three corrections the pending queue
// alone cannot make. A delete is a generation boundary — held entries before it die with the
// generation they describe, entries after it belong to a replacement create and survive, ranked
// first and by position within the row when ranks tie — and a create whose rank precedes a
// boundary already logged must not resurrect the generation the delete ended.
import {
  compareA2uiTranscriptRanks,
  sortA2uiTranscriptOrder,
  type A2uiTranscriptRank
} from './native-chat-a2ui-order'

export type A2uiOrderedEntry<T> = {
  value: T
  order: A2uiTranscriptRank | undefined
  seq: number
  /** Creates only: whether the create installed the generation, or failed as a duplicate.
   *  A logged create is a request; only an installed one supersedes a later delete. */
  installed?: boolean
}

// The helpers read `order` and `seq` only, so the atom log's `message`-shaped entries fit too.
type Ranked = { order: A2uiTranscriptRank | undefined; seq: number }

/** Transcript order, then arrival order. */
export function orderedA2uiEntries<T extends Ranked>(entries: readonly T[]): T[] {
  return sortA2uiTranscriptOrder(entries, (entry) => entry.order)
}

/** The highest rank the log has applied; an append below it replays the surface from the
 *  append's rank up. */
export function maxA2uiRank(
  a: A2uiTranscriptRank | undefined,
  b: A2uiTranscriptRank
): A2uiTranscriptRank {
  return a === undefined || compareA2uiTranscriptRanks(a, b) < 0 ? b : a
}

/** True when the create behind `rank` precedes a delete the log already holds: replaying it
 *  would resurrect the generation that delete ended. */
export function precedesA2uiDelete<T extends Ranked & { value: unknown }>(
  entries: readonly T[],
  isDelete: (value: T['value']) => boolean,
  rank: A2uiTranscriptRank
): boolean {
  return entries.some(
    (entry) =>
      entry.order !== undefined &&
      isDelete(entry.value) &&
      compareA2uiTranscriptRanks(entry.order, rank) > 0
  )
}

/**
 * The held entries a delete keeps: the ones ranked after it — the replacement generation — and,
 * on a tied rank, the ones positioned after the delete within its row. Entries before it, and
 * the unranked ones that arrived before it, described the generation the delete ended. Entries
 * for another surface are never the delete's concern.
 */
export function heldA2uiAfterDelete<T extends Ranked>(
  entries: readonly T[],
  rank: A2uiTranscriptRank,
  seq: number,
  isTarget: (entry: T) => boolean
): T[] {
  return entries.filter((entry) => {
    if (!isTarget(entry)) {
      return true
    }
    if (entry.order === undefined) {
      return entry.seq > seq
    }
    const order = compareA2uiTranscriptRanks(entry.order, rank)
    return order !== 0 ? order > 0 : entry.seq > seq
  })
}

/**
 * The ordered slice a late append replays: from the append's rank up, minus the already-
 * delivered entries the late operation cannot order against. A delivered update writes model
 * paths the batch never touches, so re-applying it would reset paths the user edited since;
 * boundaries (creates and deletes) and opaque batches keep their entries, and so does any
 * overlap between the slice and the batch's own write paths.
 */
export function a2uiReplaySlice<T extends Ranked>(
  entries: readonly T[],
  rank: A2uiTranscriptRank,
  delivered: A2uiTranscriptRank | undefined,
  batch: readonly T[],
  accessors: {
    modelPaths: (entry: T) => readonly string[]
    isBoundary: (entry: T) => boolean
    isCreate: (entry: T) => boolean
    valueOf: (entry: T) => unknown
  }
): T[] {
  const sorted = orderedA2uiEntries(entries)
  const at = sorted.findIndex(
    (entry) => entry.order !== undefined && compareA2uiTranscriptRanks(entry.order, rank) >= 0
  )
  if (at === -1) {
    return []
  }
  const batchPaths = new Set(batch.flatMap(accessors.modelPaths))
  // The paths a retained replay write touches: a retained root replacement keeps the newer
  // writes under it, so the set grows as the slice is kept.
  const affected = new Set(batchPaths)
  // A replay crossing a replacement create rebuilds that generation: the delivered writes after
  // it are its initialization, not stale state to filter.
  const slice = sorted.slice(at)
  const replacementAt = slice.findIndex(
    (entry) => accessors.isBoundary(entry) && accessors.isCreate(entry)
  )
  return slice.filter((entry, index) => {
    if (batch.includes(entry)) {
      return true
    }
    if (entry.order === undefined || delivered === undefined) {
      return true
    }
    const paths = accessors.modelPaths(entry)
    let keep: boolean
    if (compareA2uiTranscriptRanks(entry.order, delivered) > 0) {
      keep = true
    } else if (accessors.isBoundary(entry)) {
      keep = true
    } else if (paths.length === 0) {
      // Component-only and unknown operations write no model path: order-relevant, and nothing
      // for a user edit to lose.
      keep = true
    } else if (replacementAt !== -1 && index > replacementAt) {
      // The replacement generation's own writes: dropping them would rebuild it without its
      // initialization.
      keep = true
    } else if (batchPaths.size === 0) {
      // A component-only batch writes no model path, so a delivered model write has nothing to
      // do with it; replaying it would reset the user's edits.
      keep = false
    } else {
      keep = paths.some((path) => [...affected].some((other) => overlapsModelPaths(other, path)))
    }
    if (keep) {
      // The paths this write will actually replay at: narrowing rewrites it to each batch path it
      // overlaps, landing at the subtree's stop path. The set grows with the stop paths, not the
      // batch's exact write paths, so a retained root replacement keeps the newer writes under the
      // path it lands at instead of dropping the ones a sibling index shares.
      const write = a2uiModelWrite(accessors.valueOf(entry))
      const landed = paths.flatMap((path) =>
        [...batchPaths]
          .filter((batchPath) => isStrictAncestor(path, batchPath))
          .map((batchPath) => {
            const subtree = write === undefined ? undefined : subtreeAt(write.value, batchPath)
            return subtree === undefined ? batchPath : subtree.path
          })
      )
      for (const landedPath of landed.length > 0 ? landed : paths) {
        affected.add(landedPath)
      }
    }
    return keep
  })
}

function hasCreateValue(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'createSurface' in value
}

/** An exact match, or one path an ancestor of the other: `/` writes every path. Segment-wise,
 *  so a trailing empty segment names a property instead of a boundary. */
function overlapsModelPaths(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const as = segmentsOf(a)
  const bs = segmentsOf(b)
  if (as.length === 0 || bs.length === 0) {
    return a === '/' || b === '/'
  }
  return (
    (as.length < bs.length && as.every((segment, index) => segment === bs[index])) ||
    (bs.length < as.length && bs.every((segment, index) => segment === as[index]))
  )
}

/** The model paths a wire message writes: empty for messages that touch no model path, and the
 *  schema's empty string is the root like `/`. A relative path names the same node as its
 *  absolute form, so both normalize to the absolute one. */
export function a2uiModelPaths(value: unknown): readonly string[] {
  const write = a2uiModelWrite(value)
  return write === undefined ? [] : [write.path]
}

export type A2uiModelWrite = { path: string; value: unknown }

/** The wire message's model write, normalized; undefined when it writes no model path. */
export function a2uiModelWrite(value: unknown): A2uiModelWrite | undefined {
  const writer = (value as { updateDataModel?: { path?: unknown; value?: unknown } } | undefined)
    ?.updateDataModel
  if (writer === undefined || typeof writer.path !== 'string') {
    return undefined
  }
  const path =
    writer.path === '' ? '/' : writer.path.startsWith('/') ? writer.path : `/${writer.path}`
  return { path, value: writer.value }
}

function isStrictAncestor(candidate: string, path: string): boolean {
  if (candidate === path) {
    return false
  }
  const candidateSegments = segmentsOf(candidate)
  const pathSegments = segmentsOf(path)
  // The root covers everything; otherwise every candidate segment must be a complete leading
  // segment of the path — a trailing empty segment names a property, not a boundary.
  if (candidateSegments.length === 0) {
    return true
  }
  return (
    candidateSegments.length < pathSegments.length &&
    candidateSegments.every((segment, index) => segment === pathSegments[index])
  )
}

/** The path's pointer segments: the leading separator drops, interior and trailing empty
 *  segments are property names, and the root is the empty segment list. */
function segmentsOf(path: string): string[] {
  const segments = path.split('/')
  if (segments[0] === '') {
    segments.shift()
  }
  // The root: a lone trailing separator after the leading one dropped.
  if (segments.length === 1 && segments[0] === '') {
    return []
  }
  return segments
}

/** The value at a path's segments, when the walk lands. The pointer segments decode before the
 *  property read: ~1 is `/` and ~0 is `~`, the order the renderer's own decoder uses. Own
 *  properties guard every step, so a `__proto__` segment reads nothing; arrays traverse their
 *  own indices. */
function subtreeAt(value: unknown, path: string): { value: unknown; path: string } | undefined {
  let current = value
  const segments = segmentsOf(path)
  for (let walked = 0; walked < segments.length; walked += 1) {
    const segment = segments[walked] as string
    const decoded = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(current)) {
      if (decoded === '' || String(Number(decoded)) !== decoded) {
        return { value: current, path: stopPath(segments, walked) }
      }
      const index = Number(decoded)
      if (index < 0 || index >= current.length) {
        // The batch reaches an index the historical array never held: restoring the whole array
        // would replace the live entries past it with older values, so the walk reports no
        // subtree and the narrowing leaves the write out of the replay.
        return undefined
      }
      current = current[index]
      continue
    }
    // A scalar or null mid-path is the nearest conflicting ancestor: the narrowed write restores
    // it whole at the path the walk stopped, instead of deleting a leaf the setter would have
    // created around it.
    if (typeof current !== 'object' || current === null) {
      return { value: current, path: stopPath(segments, walked) }
    }
    if (!Object.hasOwn(current, decoded)) {
      return undefined
    }
    current = (current as Record<string, unknown>)[decoded]
  }
  return { value: current, path }
}

/** The ancestor path a walk stopped at: the segments it consumed, rejoined under the root. */
function stopPath(segments: readonly string[], walked: number): string {
  return `/${segments.slice(0, walked).join('/')}`
}

/**
 * A retained root write carries fields the late batch never touches: replaying it whole would
 * reset them. Narrowed, the retained write becomes a message at each batch path it overlaps,
 * carrying only that subtree — the rest of the current model stays put.
 */
export function narrowAncestorReplayWrites<T>(
  replay: readonly T[],
  batch: readonly T[],
  accessors: {
    valueOf: (entry: T) => unknown
    rewrite: (entry: T, path: string, subtree: unknown) => T
  }
): T[] {
  const batchPaths = batch.flatMap((entry) => a2uiModelPaths(accessors.valueOf(entry)))
  const out: T[] = []
  // A replay crossing a replacement create rebuilds that generation: the writes at and after it
  // are its initialization, and narrowing them to the batch's paths would strip fields the
  // replacement never carries again.
  const replacementAt = replay.findIndex((entry) => hasCreateValue(accessors.valueOf(entry)))
  for (const [index, entry] of replay.entries()) {
    // The batch's own writes stay intact: narrowing exists for retained historical writes, and
    // the batch's root write initializes fields a later batch message never carries.
    if (batch.includes(entry) || (replacementAt !== -1 && index >= replacementAt)) {
      out.push(entry)
      continue
    }
    const write = a2uiModelWrite(accessors.valueOf(entry))
    if (write === undefined) {
      out.push(entry)
      continue
    }
    // A batch path that equals or contains the write's path covers it completely: the write
    // stays intact. Narrowing applies when the batch only reaches strict descendants.
    const covered = batchPaths.some(
      (path) => path === write.path || isStrictAncestor(path, write.path)
    )
    if (covered) {
      out.push(entry)
      continue
    }
    const overlaps = batchPaths.filter((path) => isStrictAncestor(write.path, path))
    if (overlaps.length === 0) {
      out.push(entry)
      continue
    }
    for (const path of overlaps) {
      const subtree = subtreeAt(write.value, path)
      if (subtree === undefined) {
        continue
      }
      out.push(accessors.rewrite(entry, subtree.path, subtree.value))
    }
  }
  return out
}

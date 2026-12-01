import { buildLocaleLowercaseIndex } from '../../locale-lowercase-index'
import { BoundedMap } from '../../collections/bounded-map'

export const PLAIN_COUNT_SLICE_CHARS = 4096

type PlainSliceMatch = {
  readonly count: number
  readonly lastEnd: number
  readonly head: string
  readonly tail: string
  readonly length: number
}

/** Reuses match metadata for fixed plain-text slices so growing single-paragraph runs scale O(delta). */
const plainSliceCountCache = new BoundedMap<string, PlainSliceMatch>({
  maxEntries: 4096,
  maxBytes: 2 * 1024 * 1024,
  sizeOf: (entry, key) => 128 + 2 * (key.length + entry.head.length + entry.tail.length)
})

let foldBytesObserver: ((bytes: number) => void) | null = null

/** Test-only hook for asserting incremental folded-byte bounds across streaming revisions. */
export function setNativeChatFindFoldObserver(observer: ((bytes: number) => void) | null): void {
  foldBytesObserver = observer
}

export function foldFindText(text: string): string {
  foldBytesObserver?.(text.length)
  if (!/[\u0080-\uffff]/.test(text)) {
    return text.toLocaleLowerCase()
  }
  let normalized = ''
  for (const char of text) {
    normalized += char.toLocaleLowerCase()
  }
  return normalized
}

export function foldNativeChatFindQuery(query: string): string {
  return buildLocaleLowercaseIndex(query).text
}

function countInFoldedFrom(
  folded: string,
  foldedQuery: string,
  startAt: number
): { count: number; lastEnd: number } {
  let count = 0
  let lastEnd = startAt
  for (
    let at = folded.indexOf(foldedQuery, startAt);
    at !== -1;
    at = folded.indexOf(foldedQuery, at + foldedQuery.length)
  ) {
    count += 1
    lastEnd = at + foldedQuery.length
  }
  return { count, lastEnd }
}

function sliceMatchFor(slice: string, foldedQuery: string): PlainSliceMatch {
  const cacheKey = `${foldedQuery}\0${slice}`
  const cached = plainSliceCountCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const folded = foldFindText(slice)
  const { count, lastEnd } = countInFoldedFrom(folded, foldedQuery, 0)
  const overlap = Math.max(0, foldedQuery.length - 1)
  const head = overlap > 0 ? folded.slice(0, overlap) : ''
  const tailStart = Math.max(lastEnd, folded.length - overlap)
  const tail = overlap > 0 ? folded.slice(tailStart) : ''
  const entry: PlainSliceMatch = { count, lastEnd, head, tail, length: folded.length }
  plainSliceCountCache.set(cacheKey, entry)
  return entry
}

/** Counts non-overlapping occurrences across logically joined text parts in O(delta) via fixed-size cached slices. */
export function countJoinedFindParts(parts: readonly string[], foldedQuery: string): number {
  if (!foldedQuery) {
    return 0
  }
  const overlap = foldedQuery.length - 1
  if (parts.length === 1 && parts[0]!.length <= PLAIN_COUNT_SLICE_CHARS) {
    return countInFoldedFrom(foldFindText(parts[0]!), foldedQuery, 0).count
  }
  let total = 0
  let carry = ''
  for (const part of parts) {
    for (let offset = 0; offset < part.length; offset += PLAIN_COUNT_SLICE_CHARS) {
      const slice = part.slice(offset, offset + PLAIN_COUNT_SLICE_CHARS)
      if (!slice) {
        continue
      }
      if (carry.length === 0 || overlap === 0) {
        const meta = sliceMatchFor(slice, foldedQuery)
        total += meta.count
        carry = meta.tail
        continue
      }
      const meta = sliceMatchFor(slice, foldedQuery)
      const bridge = carry + meta.head
      const crossAt = bridge.indexOf(foldedQuery)
      if (crossAt === -1) {
        total += meta.count
        if (meta.count > 0) {
          carry = meta.tail
        } else {
          const combined = carry + meta.tail
          carry = combined.length > overlap ? combined.slice(combined.length - overlap) : combined
        }
        continue
      }
      total += 1
      const consumedInSlice = crossAt + foldedQuery.length - carry.length
      const folded = foldFindText(slice)
      const rest = countInFoldedFrom(folded, foldedQuery, consumedInSlice)
      total += rest.count
      const tailStart = Math.max(rest.lastEnd, folded.length - overlap)
      carry = folded.slice(tailStart)
    }
  }
  return total
}

/** Case-insensitive, non-overlapping, using the same per-character folding as DOM highlighting. */
export function countNativeChatFindMatches(text: string, foldedQuery: string): number {
  if (!foldedQuery) {
    return 0
  }
  return countJoinedFindParts([text], foldedQuery)
}

/** Every drawn text run is a literal slice of the source unless an entity, escape, or bot mention rewrote it. */
export function nativeChatFindSourceMayMatch(source: string, foldedQuery: string): boolean {
  return (
    foldFindText(source).includes(foldedQuery) ||
    source.includes('&') ||
    source.includes('\\') ||
    source.includes('](bot:')
  )
}

export function countNativeChatFindSegments(
  segments: readonly string[],
  foldedQuery: string
): number {
  let count = 0
  for (const segment of segments) {
    count += countNativeChatFindMatches(segment, foldedQuery)
  }
  return count
}

const blockCountCache = new BoundedMap<string, number>({
  maxEntries: 4096,
  maxBytes: 2 * 1024 * 1024,
  sizeOf: (_count, key) => 96 + 2 * key.length
})

export function countCachedFindBlock(
  block: string,
  foldedQuery: string,
  countFresh: () => number
): number {
  const cacheKey = `${foldedQuery}\0${block}`
  const cached = blockCountCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const count = countFresh()
  if (block.length <= PLAIN_COUNT_SLICE_CHARS * 4) {
    blockCountCache.set(cacheKey, count)
  }
  return count
}

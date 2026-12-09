// UTF-16 slice bounds can split surrogate pairs and multi-codepoint grapheme clusters (ZWJ, flags, combining marks).

// Why a window: `segment()` copies its whole input, which a bound in a multi-megabyte terminal line
// would pay on every call. A break depends only on the text before it, so the window is exact unless
// the cluster reaches its edge. That cluster (stacked combining marks) is cut inside, keeping
// surrogate pairs, so a slice to a limit above the window always makes progress.
const GRAPHEME_WINDOW_UNITS = 64

let graphemeSegmenter: Intl.Segmenter | null | undefined

function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null
  }
  return graphemeSegmenter
}

function graphemeBoundsAt(value: string, index: number): [start: number, end: number] {
  if (index <= 0) {
    return [0, 0]
  }
  if (index >= value.length) {
    return [value.length, value.length]
  }
  const prev = value.charCodeAt(index - 1)
  const next = value.charCodeAt(index)
  // ASCII fast path: in UAX #29 every ASCII pair except CRLF has a grapheme boundary between them.
  if (prev < 0x80 && next < 0x80 && !(prev === 0x0d && next === 0x0a)) {
    return [index, index]
  }
  const pairBounds: [number, number] =
    isHighSurrogate(prev) && isLowSurrogate(next) ? [index - 1, index + 1] : [index, index]
  const segmenter = getGraphemeSegmenter()
  if (!segmenter) {
    return pairBounds
  }
  let from = Math.max(0, index - GRAPHEME_WINDOW_UNITS)
  if (from > 0 && isSurrogatePairAt(value, from - 1)) {
    from -= 1
  }
  let to = Math.min(value.length, index + GRAPHEME_WINDOW_UNITS)
  if (to < value.length && isSurrogatePairAt(value, to - 1)) {
    to += 1
  }
  const hit = segmenter.segment(value.slice(from, to)).containing(index - from)
  if (!hit) {
    return pairBounds
  }
  const start = from + hit.index
  const end = start + hit.segment.length
  if ((start === from && from > 0) || (end === to && to < value.length)) {
    return pairBounds
  }
  return start === index ? [index, index] : [start, end]
}

function isSurrogatePairAt(value: string, index: number): boolean {
  return isHighSurrogate(value.charCodeAt(index)) && isLowSurrogate(value.charCodeAt(index + 1))
}

/** Largest extended grapheme cluster boundary at or before `index`. */
export function graphemeBoundaryFloor(value: string, index: number): number {
  return graphemeBoundsAt(value, index)[0]
}

/** Smallest extended grapheme cluster boundary at or after `index`. */
export function graphemeBoundaryCeil(value: string, index: number): number {
  return graphemeBoundsAt(value, index)[1]
}

/** Cut to `limit` UTF-16 code units without splitting a trailing grapheme cluster. */
export function sliceAtCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  return value.slice(0, graphemeBoundaryFloor(value, limit))
}

/** Cut to at most `limit` UTF-16 code units without splitting a grapheme cluster (or surrogate pair). */
export function sliceAtGraphemeCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  const end = graphemeBoundaryFloor(value, limit)
  if (end > 0) {
    return value.slice(0, end)
  }
  // A first cluster longer than the limit (stacked combining marks) would otherwise clip to nothing.
  return value.slice(0, isHighSurrogate(value.charCodeAt(limit - 1)) ? limit - 1 : limit)
}

/** Cut from `start` without stranding a leading tail of a split grapheme cluster. */
export function sliceFromCodeUnitStart(value: string, start: number): string {
  if (start <= 0) {
    return value
  }
  if (start >= value.length) {
    return ''
  }
  return value.slice(graphemeBoundaryCeil(value, start))
}

/** Keep at most the last `limit` UTF-16 code units without splitting a leading surrogate pair. */
export function sliceTailAtCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  return sliceFromCodeUnitStart(value, value.length - limit)
}

/** Cut to `limit` code units, then append an ellipsis past the limit only when the text was longer. */
export function ellipsizeCodeUnits(value: string, limit: number): string {
  return value.length > limit ? `${sliceAtCodeUnitLimit(value, limit)}\u2026` : value
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

export function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/** UTF-16 width of the code point at `index`: 2 for a surrogate pair, else 1. */
export function codePointWidthAt(text: string, index: number): number {
  return isHighSurrogate(text.charCodeAt(index)) && isLowSurrogate(text.charCodeAt(index + 1))
    ? 2
    : 1
}

const SHORT_CLIP_INPUT = 160

/** Collapse whitespace into single spaces up to `limit + 1` code units to bound output allocation on large inputs. */
function collapsedPrefix(value: string, limit: number): string {
  if (value.length <= SHORT_CLIP_INPUT) {
    return value.replace(/\s+/g, ' ').trim()
  }
  let collapsed = ''
  let pendingSpace = false
  const whitespace = /\s+/y
  for (let index = 0; index < value.length;) {
    whitespace.lastIndex = index
    if (whitespace.test(value)) {
      index = whitespace.lastIndex
      pendingSpace = collapsed.length > 0
      continue
    }
    if (pendingSpace) {
      collapsed += ' '
      pendingSpace = false
      if (collapsed.length > limit) {
        return collapsed
      }
    }
    collapsed += value[index++]
    if (collapsed.length > limit) {
      return collapsed
    }
  }
  return collapsed
}

/** At most `limit` code units, cut at the last word break with "…" when it doesn't fit; a single
 *  word longer than the limit is cut inside it. Whitespace is folded so it reads as one line. */
export function clipAtWord(value: string, limit: number): string {
  const line = collapsedPrefix(value, limit)
  if (line.length <= limit) {
    return line
  }
  const room = sliceAtCodeUnitLimit(line, Math.max(limit - 1, 0))
  // The room ends on a word when a space follows it; else at its last break past half the room, as an
  // earlier one would leave too little.
  const lastSpace = line[room.length] === ' ' ? room.length : room.lastIndexOf(' ')
  const cut = lastSpace > room.length / 2 ? room.slice(0, lastSpace) : room
  // Escaped: the orcad server bundle must stay ASCII.
  return `${cut.trimEnd().replace(/[\s,;:\u2013\u2014-]+$/u, '')}\u2026`
}

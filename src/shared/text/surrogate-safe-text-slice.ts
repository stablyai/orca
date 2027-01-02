// UTF-16 slice bounds can split astral characters and leave lone surrogates rendered as U+FFFD.

/** Exactly `limit` UTF-16 code units, one less at a surrogate pair. Can split an emoji or accented letter:
 *  only for text compared with another cut of it (saved, or made by another version or program). */
export function sliceAtExactCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  const end = isHighSurrogate(value.charCodeAt(limit - 1)) ? limit - 1 : limit
  return value.slice(0, end)
}

/** How far to look back for the start of a character: about two of the longest emoji. */
const MAX_LOOK_BACK = 32

/** Cut to at most `limit` UTF-16 code units, between whole characters as a person sees them.
 *  One longer than the look-back, or than the whole limit, is cut as the exact cut does. */
export function sliceAtCodeUnitLimit(value: string, limit: number): string {
  if (limit > 0 && value.length > limit) {
    for (let end = limit; end > 0 && end >= limit - MAX_LOOK_BACK; end -= 1) {
      if (startsCharacter(value, end)) {
        return value.slice(0, end)
      }
    }
  }
  return sliceAtExactCodeUnitLimit(value, limit)
}

// Not Intl.Segmenter: phones have none, and a process waits about 6 ms for its first one.
const JOINS_NEXT = [
  '\\r\\u200d\\ud800-\\udfff',
  // Arabic and Indic signs written in front of their letter, and Indic signs that tie two letters.
  '\\u0600-\\u0605\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u0d4e\\u{11000}-\\u{11fff}',
  '\\u094d\\u09cd\\u0acd\\u0b4d\\u0c4d\\u0d4d\\u1039\\u17d2\\u1a60\\u1b44\\u1bab\\ua9c0\\uaaf6\\u{10a3f}',
  // Loose Hangul parts.
  '\\u1100-\\u115f\\ua960-\\ua97c'
].join('')
const JOINS_PREVIOUS =
  '\\p{M}\\p{Cf}\\u0e33\\u0eb3\\uff9e\\uff9f\\u1160-\\u11ff\\ud7b0-\\ud7fb\\u{16d63}\\u{16d67}-\\u{16d6a}\\u{1f3fb}-\\u{1f3ff}\\ud800-\\udfff'
const FLAG_LETTER = '\\u{1f1e6}-\\u{1f1ff}'
const CHARACTER_START = new RegExp(
  `(?<![${JOINS_NEXT}])[^${JOINS_PREVIOUS}${FLAG_LETTER}]|(?<=(?:^|[^${JOINS_NEXT}${FLAG_LETTER}])(?:[${FLAG_LETTER}]{2}){0,32})[${FLAG_LETTER}]`,
  'uy'
)

/** False when unsure. */
function startsCharacter(text: string, index: number): boolean {
  const before = text.charCodeAt(index - 1)
  const code = text.charCodeAt(index)
  if (before < 0x300 && code < 0x300) {
    return before !== 0x0d || code !== 0x0a
  }
  if (isHighSurrogate(before)) {
    return false
  }
  CHARACTER_START.lastIndex = index
  return CHARACTER_START.test(text)
}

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

/** Cut to at most `limit` UTF-16 code units without splitting a grapheme cluster (or surrogate pair). */
export function sliceAtGraphemeCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  const segmenter = getGraphemeSegmenter()
  if (!segmenter) {
    return sliceAtExactCodeUnitLimit(value, limit)
  }
  let end = 0
  // Boundaries up to `limit` depend only on earlier text and the code point at `limit` (at most 2 units),
  // so segmenting this prefix keeps cost bounded on huge inputs.
  for (const { index, segment } of segmenter.segment(value.slice(0, limit + 2))) {
    const nextEnd = index + segment.length
    if (nextEnd > limit) {
      break
    }
    end = nextEnd
  }
  // A first cluster longer than the limit (stacked combining marks) would otherwise clip to nothing.
  return end === 0 ? sliceAtExactCodeUnitLimit(value, limit) : value.slice(0, end)
}

/** Cut from `start` without stranding a leading low surrogate from a split pair. */
export function sliceFromCodeUnitStart(value: string, start: number): string {
  if (start <= 0) {
    return value
  }
  if (start >= value.length) {
    return ''
  }
  const from = isLowSurrogate(value.charCodeAt(start)) ? start + 1 : start
  return value.slice(from)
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
export function collapsedPrefix(value: string, limit: number): string {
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
  const room = sliceAtExactCodeUnitLimit(line, Math.max(limit - 1, 0))
  // Choose the word break before backing up to a grapheme boundary so the half-room threshold stays fixed.
  const lastSpace = line[room.length] === ' ' ? room.length : room.lastIndexOf(' ')
  const end = lastSpace > room.length / 2 ? lastSpace : room.length
  const cut = sliceAtGraphemeCodeUnitLimit(line, end)
  // Escaped: the orcad server bundle must stay ASCII.
  return `${cut.trimEnd().replace(/[\s,;:\u2013\u2014-]+$/u, '')}\u2026`
}

export type MatchRange = { start: number; end: number }

/** Fold case/Unicode with reverse offsets; omit tables when code-unit positions stay unchanged, as for ASCII. */
export type NormalizedText = {
  original: string
  normalized: string
  starts: Int32Array | null
  ends: Int32Array | null
}

const ASCII_FAST_PATH = /^[\t\n\v\f\r -~]*$/
// Fold tabs/newlines to space using a fixed-width class so the fast path preserves offsets.
const ASCII_CONTROL_SPACE = /[\t\n\v\f\r]/g
// Hangul vowel/final jamo are letters, not \p{M}, yet NFC composes them into the preceding syllable.
const COMBINING_MARK = /[\p{M}\u1160-\u11ff\ud7b0-\ud7ff]/u
const UNICODE_SPACE = /\s/u

function isCombiningMark(codePoint: number): boolean {
  return COMBINING_MARK.test(String.fromCodePoint(codePoint))
}

/** Turkish İ lowercases to i + U+0307 (dot above). */
export const LOWERCASE_DOTTED_I = 'i\u0307'

/** Drop the dot of a lowercased Turkish İ so a plain-i query still matches; re-compose any other marks. */
export function foldDottedI(lower: string): string {
  if (lower === LOWERCASE_DOTTED_I) {
    return 'i'
  }
  return lower.includes(LOWERCASE_DOTTED_I)
    ? lower.replaceAll(LOWERCASE_DOTTED_I, 'i').normalize('NFC')
    : lower
}

function foldChunk(chunk: string): string {
  if (UNICODE_SPACE.test(chunk) && chunk.trim() === '') {
    return ' '
  }
  // Folding ı before composition preserves the original range of any attached marks.
  const source = chunk.startsWith('\u0131') ? `i${chunk.slice(1)}` : chunk
  return foldDottedI(source.normalize('NFC').toLowerCase())
}

const CHUNK = new RegExp(`.${COMBINING_MARK.source}*`, 'gsu')

/** Like indexed text, without reverse offsets. Below U+0300 there are no marks or NFC changes. */
export function normalizePalettePhrase(text: string): string {
  const simple = !/[\u0300-\uffff]/.test(text)
  if (!simple && COMBINING_MARK.test(text)) {
    return text.replace(CHUNK, foldChunk).replaceAll('ς', 'σ').replace(/ +/g, ' ').trim()
  }
  const source = text.includes('ı') ? text.replaceAll('ı', 'i') : text
  const lower = foldDottedI((simple ? source : source.normalize('NFC')).toLowerCase())
  const folded = lower.includes('ς') ? lower.replaceAll('ς', 'σ') : lower
  return /[^\S ]|  /.test(folded) ? folded.replace(/\s+/g, ' ').trim() : folded.trim()
}

/** Fold once; retain combining marks with their base so NFC ranges cannot split graphemes. */
export function normalizePaletteText(
  original: string,
  bareDotlessI: 'fold' | 'preserve' = 'fold'
): NormalizedText {
  if (ASCII_FAST_PATH.test(original)) {
    return {
      original,
      normalized: original.toLowerCase().replace(ASCII_CONTROL_SPACE, ' '),
      starts: null,
      ends: null
    }
  }

  let normalized = ''
  const starts: number[] = []
  const ends: number[] = []
  let identity = true
  let index = 0

  while (index < original.length) {
    const codePoint = original.codePointAt(index) as number
    const baseEnd = index + (codePoint > 0xffff ? 2 : 1)
    let end = baseEnd
    while (end < original.length) {
      const next = original.codePointAt(end) as number
      if (!isCombiningMark(next)) {
        break
      }
      end += next > 0xffff ? 2 : 1
    }

    const chunk = original.slice(index, end)
    const folded = bareDotlessI === 'preserve' && chunk === '\u0131' ? chunk : foldChunk(chunk)
    if (folded.length !== end - index || (end !== baseEnd && folded !== chunk)) {
      identity = false
    }
    for (let offset = 0; offset < folded.length; offset += 1) {
      starts.push(index)
      ends.push(end)
    }
    normalized += folded
    index = end
  }
  // Fold ς to σ so a typed ς also finds Σ; one pass over the result is cheaper than one per chunk.
  normalized = normalized.replaceAll('\u03c2', '\u03c3')

  if (identity) {
    return { original, normalized, starts: null, ends: null }
  }
  return { original, normalized, starts: Int32Array.from(starts), ends: Int32Array.from(ends) }
}

export function mapNormalizedRange(text: NormalizedText, start: number, end: number): MatchRange {
  if (end <= start) {
    return { start: 0, end: 0 }
  }
  if (!text.starts || !text.ends) {
    return { start, end }
  }
  const clampedStart = Math.max(0, Math.min(start, text.normalized.length - 1))
  const clampedEnd = Math.max(clampedStart, Math.min(end, text.normalized.length) - 1)
  return { start: text.starts[clampedStart], end: text.ends[clampedEnd] }
}

export function mergeMatchRanges(ranges: readonly MatchRange[]): MatchRange[] {
  if (ranges.length <= 1) {
    return [...ranges]
  }
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: MatchRange[] = [{ ...sorted[0] }]
  for (const range of sorted.slice(1)) {
    const last = merged.at(-1) as MatchRange
    if (range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

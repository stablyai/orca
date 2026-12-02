// A long label shortened in the middle, keeping as much of its start and end as fit, evenly. It cuts
// between graphemes, so an emoji or an accented letter is never split.

const ELLIPSIS = '…'
// One per UI locale: a handful at most.
const segmenters = new Map<string, Intl.Segmenter>()

function graphemes(text: string, locale: string | undefined): string[] {
  // Without Intl.Segmenter, cut between code points: never inside a surrogate pair, though a joined emoji may part.
  if (typeof Intl.Segmenter !== 'function') {
    return Array.from(text)
  }
  const key = locale ?? ''
  let segmenter = segmenters.get(key)
  if (!segmenter) {
    segmenter = new Intl.Segmenter(locale, { granularity: 'grapheme' })
    segmenters.set(key, segmenter)
  }
  return Array.from(segmenter.segment(text), (part) => part.segment)
}

/** `text`, or its start and end around "…", the longest that `fits`; the end gets the odd grapheme. */
export function middleEllipsis(
  text: string,
  fits: (candidate: string) => boolean,
  locale?: string
): string {
  if (fits(text)) {
    return text
  }
  const parts = graphemes(text, locale)
  const shortened = (kept: number): string =>
    parts.slice(0, Math.floor(kept / 2)).join('') +
    ELLIPSIS +
    parts.slice(parts.length - Math.ceil(kept / 2)).join('')
  // Binary search on the graphemes kept: fitting only shrinks as more are kept.
  let low = 0
  let high = parts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(shortened(mid))) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return shortened(low)
}

/** An email shortened so the name before "@" stays whole (it is what tells accounts on one domain
 *  apart) and the domain loses its middle; anything else, or a name too long to keep, is cut evenly. */
export function emailEllipsis(
  text: string,
  fits: (candidate: string) => boolean,
  locale?: string
): string {
  if (fits(text)) {
    return text
  }
  const at = text.lastIndexOf('@')
  const name = text.slice(0, at + 1)
  if (at <= 0 || at === text.length - 1 || !fits(`${name}${ELLIPSIS}`)) {
    return middleEllipsis(text, fits, locale)
  }
  return name + middleEllipsis(text.slice(at + 1), (domain) => fits(name + domain), locale)
}

// Why 16: a word snap that would drop more than this loses too much of a long unspaced word.
const WORD_SNAP_GRAPHEMES = 16
const wordSegmenters = new Map<string, Intl.Segmenter>()

/** Grapheme counts at which a word ends, used to cut a shortened text between words. */
function wordEnds(parts: readonly string[], locale: string | undefined): Set<number> {
  const ends = new Set<number>()
  if (typeof Intl.Segmenter !== 'function') {
    // Without word data, a whitespace grapheme is the only known boundary.
    parts.forEach((part, index) => {
      if (/^\s+$/u.test(part)) {
        ends.add(index)
      }
    })
    return ends
  }
  const key = locale ?? ''
  let segmenter = wordSegmenters.get(key)
  if (!segmenter) {
    segmenter = new Intl.Segmenter(locale, { granularity: 'word' })
    wordSegmenters.set(key, segmenter)
  }
  let offset = 0
  let index = 0
  const text = parts.join('')
  for (const word of segmenter.segment(text)) {
    // Map each word's UTF-16 end back to a grapheme count.
    const end = word.index + word.segment.length
    while (index < parts.length && offset < end) {
      offset += parts[index].length
      index++
    }
    if (offset === end) {
      ends.add(index)
    }
  }
  return ends
}

/**
 * `text`'s start and "…", the longest that `fits`, cut at a word end within the last 16 graphemes
 * when one exists; null when not even one grapheme fits. Without Intl.Segmenter (Hermes) it cuts
 * between code points: never inside a surrogate pair, though a joined emoji or a combining mark may part.
 */
export function endEllipsis(
  text: string,
  fits: (candidate: string) => boolean,
  locale?: string
): string | null {
  if (fits(text)) {
    return text
  }
  const parts = graphemes(text, locale)
  const shortened = (kept: number): string => parts.slice(0, kept).join('').trimEnd() + ELLIPSIS
  // Fitting only shrinks as more graphemes are kept.
  let low = 0
  let high = parts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(shortened(mid))) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  // Never a bare "…".
  if (low < 1 || parts.slice(0, low).join('').trim() === '' || !fits(shortened(low))) {
    return null
  }
  const ends = wordEnds(parts.slice(0, low + 1), locale)
  for (let kept = low; kept >= Math.max(1, low - WORD_SNAP_GRAPHEMES); kept--) {
    if (ends.has(kept) && parts.slice(0, kept).join('').trim() !== '') {
      return shortened(kept)
    }
  }
  return shortened(low)
}

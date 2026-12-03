// A long label shortened in the middle, keeping as much of its start and end as fit, evenly. It cuts
// between graphemes, so an emoji or an accented letter is never split.

const ELLIPSIS = '…'
// One per UI locale: a handful at most.
const segmenters = new Map<string, Intl.Segmenter>()

/** `text` split into what a reader sees as single characters. */
export function graphemes(text: string, locale: string | undefined): string[] {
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

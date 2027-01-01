import type { SearchMatch } from './code-search-types'
import { sliceTailAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'

// Keep nearby context so long prefixes do not push the match out of view.
const BEFORE_MAX = 26
let graphemeSegmenter: Intl.Segmenter | undefined

/** Drop the first grapheme of a preview tail if the cut falls inside it. */
export function dropPartialSearchPreviewGrapheme(before: string, tail: string): string {
  const start = before.length - tail.length
  if (start === 0 || tail.length === 0) {
    return tail
  }
  const previous = before.charCodeAt(start - 1)
  const next = before.charCodeAt(start)
  // ASCII cuts are grapheme boundaries except between CR and LF.
  if (previous < 0x80 && next < 0x80 && !(previous === 0x0d && next === 0x0a)) {
    return tail
  }
  if (typeof Intl.Segmenter !== 'function') {
    return tail
  }
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const first = graphemeSegmenter.segment(before).containing(start)
  return first && first.index < start ? before.slice(first.index + first.segment.length) : tail
}

/** A result line split around its match, with the text before it trimmed to a little context. */
export function searchMatchLineParts(
  match: Pick<
    SearchMatch,
    'lineContent' | 'column' | 'matchLength' | 'displayColumn' | 'displayMatchLength'
  >
): { before: string; match: string; after: string } {
  const content = match.lineContent
  const col = (match.displayColumn ?? match.column) - 1
  const len = match.displayMatchLength ?? match.matchLength
  if (col >= 0 && col + len <= content.length) {
    const rawBefore = content.slice(0, col).trimStart()
    let before = rawBefore
    if (rawBefore.length > BEFORE_MAX) {
      const tail = sliceTailAtCodeUnitLimit(rawBefore, BEFORE_MAX).replace(/^\p{M}+/u, '')
      before = `…${dropPartialSearchPreviewGrapheme(rawBefore, tail)}`
    }
    return { before, match: content.slice(col, col + len), after: content.slice(col + len) }
  }
  return { before: content, match: '', after: '' }
}

import { READ_ALOUD_SEGMENT_MAX_CHARS, READ_ALOUD_SPOKEN_MAX_CHARS } from './read-aloud-limits'

// CJK sentence ends need no space after them.
const SENTENCE_END = /(?<=[.!?…])\s+|(?<=[。！？])\s*/

/** A cut at `index`, moved back one if it would split a surrogate pair (an emoji). */
function safeCut(text: string, index: number): number {
  const code = text.charCodeAt(index - 1)
  return code >= 0xd800 && code <= 0xdbff ? index - 1 : index
}

/**
 * Splits spoken text into synthesis requests: never across a line (one block per line),
 * packing whole sentences up to READ_ALOUD_SEGMENT_MAX_CHARS and hard-splitting longer runs
 * at a space. Stops before the total passes READ_ALOUD_SPOKEN_MAX_CHARS.
 */
export function splitSpokenSegments(text: string): string[] {
  const segments: string[] = []
  let total = 0
  // Returns false once the spoken cap is reached.
  const push = (segment: string): boolean => {
    const piece = segment.trim()
    if (!piece) {
      return true
    }
    const next = total + (segments.length > 0 ? 1 : 0) + piece.length
    if (next > READ_ALOUD_SPOKEN_MAX_CHARS) {
      return false
    }
    segments.push(piece)
    total = next
    return true
  }
  for (const block of text.split('\n')) {
    let current = ''
    for (const sentence of block.trim().split(SENTENCE_END)) {
      if (!sentence) {
        continue
      }
      const joined = current ? `${current} ${sentence}` : sentence
      if (joined.length <= READ_ALOUD_SEGMENT_MAX_CHARS) {
        current = joined
        continue
      }
      if (!push(current)) {
        return segments
      }
      current = ''
      let rest = sentence
      while (rest.length > READ_ALOUD_SEGMENT_MAX_CHARS) {
        const space = rest.lastIndexOf(' ', READ_ALOUD_SEGMENT_MAX_CHARS)
        const cut = space > 0 ? space : safeCut(rest, READ_ALOUD_SEGMENT_MAX_CHARS)
        if (!push(rest.slice(0, cut))) {
          return segments
        }
        rest = rest.slice(cut).trimStart()
      }
      current = rest
    }
    if (!push(current)) {
      return segments
    }
  }
  return segments
}

import { RTL_LETTER_PATTERN } from './first-strong-text-direction'

// Why: an ASCII quote right after a digit is an inch mark (6"), so it never opens a quotation.
const QUOTED_PATTERN = /(?<!\p{N})"[^"\n]*"|“[^“”\n]*”/gu
const LATIN_LETTER_PATTERN = /\p{Script=Latin}/u

/** `[start, end)` of each double-quoted phrase made only of Latin-script prose. Isolated left to right inside a
 *  right-to-left paragraph, it keeps punctuation inside the quotes (`"I can't."`) beside its words. */
export function latinQuotedRuns(text: string): [number, number][] {
  if (!text.includes('"') && !text.includes('“')) {
    return []
  }
  const runs: [number, number][] = []
  for (const match of text.matchAll(QUOTED_PATTERN)) {
    if (LATIN_LETTER_PATTERN.test(match[0]) && !RTL_LETTER_PATTERN.test(match[0])) {
      runs.push([match.index, match.index + match[0].length])
    }
  }
  return runs
}

/** The same runs, only for a paragraph that contains right-to-left letters. */
export function ltrQuotedRuns(text: string): [number, number][] {
  return RTL_LETTER_PATTERN.test(text) ? latinQuotedRuns(text) : []
}

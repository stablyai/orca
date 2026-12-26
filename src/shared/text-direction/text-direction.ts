export type TextDirection = 'ltr' | 'rtl'

// Scripts written right to left. JS regexes cannot match Bidi_Class, so the scripts are listed.
const RTL_SCRIPT_CLASS =
  '\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}\\p{Script=Samaritan}\\p{Script=Mandaic}\\p{Script=Adlam}\\p{Script=Hanifi_Rohingya}\\p{Script=Yezidi}'
const RTL_LETTER = new RegExp(`[${RTL_SCRIPT_CLASS}]`, 'u')
const LTR_LETTER = new RegExp(`(?![${RTL_SCRIPT_CLASS}])\\p{L}`, 'u')
const LETTER = /\p{L}/u
const WORD = /\S+/g

/** Direction of one whitespace-separated word, from its first letter; null without letters. */
function wordDirection(word: string): TextDirection | null {
  for (const char of word) {
    // Persian and Arabic digits are in the Arabic script but are not letters.
    if (LETTER.test(char)) {
      return RTL_LETTER.test(char) ? 'rtl' : 'ltr'
    }
  }
  return null
}

/**
 * Counts words by direction across text fed in pieces (prose around skipped code, for example).
 *
 * Unicode's first-strong rule lays out "React یک کتابخانه است" left to right because it starts
 * with a Latin word. Persian, Arabic and Hebrew prose routinely starts with a product name, so
 * the majority of words decides, and the first word gets an extra vote to break near-ties.
 */
export class TextDirectionTally {
  private rtl = 0
  private ltr = 0
  private first: TextDirection | null = null

  add(text: string): void {
    const hasRtl = RTL_LETTER.test(text)
    if (!hasRtl && !LETTER.test(text)) {
      return
    }
    for (const word of text.match(WORD) ?? []) {
      // Text without right-to-left letters only needs to know whether a word has a letter.
      const direction = hasRtl ? wordDirection(word) : LETTER.test(word) ? 'ltr' : null
      if (direction) {
        this.count(direction)
      }
    }
  }

  private count(direction: TextDirection): void {
    this.first ??= direction
    if (direction === 'rtl') {
      this.rtl += 1
    } else {
      this.ltr += 1
    }
  }

  /** Null when no word had a letter: the text has no direction of its own. */
  result(): TextDirection | null {
    if (this.first === null) {
      return null
    }
    const rtl = this.rtl + (this.first === 'rtl' ? 1 : 0)
    const ltr = this.ltr + (this.first === 'ltr' ? 1 : 0)
    if (rtl === ltr) {
      return this.first
    }
    return rtl > ltr ? 'rtl' : 'ltr'
  }
}

export function detectTextDirection(text: string): TextDirection | null {
  const tally = new TextDirectionTally()
  tally.add(text)
  return tally.result()
}

/** A run of words without right-to-left letters, spaces between them included: isolating each
 *  word alone would make the words neutral and reverse their order. */
const LTR_RUN = new RegExp(`[^\\s${RTL_SCRIPT_CLASS}]+(?:\\s+[^\\s${RTL_SCRIPT_CLASS}]+)*`, 'gu')
/** Sentence punctuation around a run belongs to the surrounding right-to-left text. */
const LEADING_PUNCTUATION = /^[([{«"'“‘]+/u
const TRAILING_PUNCTUATION = new Set('.,;:!?،؛)]}»"\'”’…')
const BRACKET_OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
const BRACKET_CHARS = new Set('()[]{}')

/** Length of trailing punctuation to trim, keeping closers that balance an opener (`foo()`). */
function trailingTrimLength(run: string): number {
  // Backward scan: an end-anchored regex backtracks quadratically on a long punctuation run.
  let start = run.length
  while (start > 0 && TRAILING_PUNCTUATION.has(run[start - 1])) {
    start -= 1
  }
  const trailing = run.slice(start)
  if (!trailing) {
    return 0
  }
  // Bracket counts of the kept text, updated as characters are trimmed (linear, not quadratic).
  const counts = new Map<string, number>()
  for (const char of run) {
    if (BRACKET_CHARS.has(char)) {
      counts.set(char, (counts.get(char) ?? 0) + 1)
    }
  }
  let trim = 0
  while (trim < trailing.length) {
    const char = trailing[trailing.length - 1 - trim]
    const opener = BRACKET_OPENER[char]
    if (opener) {
      const closers = (counts.get(char) ?? 0) - 1
      if ((counts.get(opener) ?? 0) > closers) {
        break
      }
      counts.set(char, closers)
    }
    trim += 1
  }
  return trim
}

/** Stands for a non-text child when text is joined: a right-to-left letter ends any run. */
export const LTR_RUN_BREAK = '\u05D0'

/**
 * [start, end) ranges of left-to-right runs (`~/.orca`, `@name`, `Node.js 22`) to isolate inside
 * right-to-left text, so their punctuation and digits keep their order instead of resolving
 * right to left and moving to the wrong end.
 */
export function ltrRunRanges(text: string): [number, number][] {
  if (!LTR_LETTER.test(text)) {
    return []
  }
  const ranges: [number, number][] = []
  for (const match of text.matchAll(LTR_RUN)) {
    const raw = match[0]
    const lead = LEADING_PUNCTUATION.exec(raw)?.[0].length ?? 0
    const trail = trailingTrimLength(raw.slice(lead))
    const start = match.index + lead
    const end = match.index + raw.length - trail
    if (end > start && LTR_LETTER.test(text.slice(start, end))) {
      ranges.push([start, end])
    }
  }
  return ranges
}

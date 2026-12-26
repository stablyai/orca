// Avoid ICU collators: Electron/phone/Node versions differ. Shared sidebar order uses Unicode arithmetic.

const DIGIT_0 = 0x30
const DIGIT_9 = 0x39

function isAsciiDigit(code: number): boolean {
  return code >= DIGIT_0 && code <= DIGIT_9
}

// Accents, Arabic and Hebrew points, the Hindi dot (फ़) and Thai and Lao tones. Other marks are
// vowel signs, which spell the word: मेल is mail, माल is goods.
const ACCENT_MARKS =
  /(?=[\p{Script=Inherited}\p{Script=Arabic}\p{Script=Hebrew}\u093c\u0e47-\u0e4e\u0ec8-\u0ece])\p{M}/gu

// Everything but the Hangul letters NFD splits syllables into.
const NON_HANGUL_RUNS = /[^\u1100-\u11ff]+/g

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 0x80) {
      return false
    }
  }
  return true
}

function isFoldedAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0x80 || (code >= 0x41 && code <= 0x5a)) {
      return false
    }
  }
  return true
}

/** Primary key: case and accents ignored, so "Éclair" sorts beside "eclair". */
function foldSidebarText(text: string): string {
  if (isFoldedAscii(text)) {
    return text
  }
  const lower = text.toLowerCase()
  // Why: NFC joins vowel signs that NFD split (Bengali ো); Hangul stays split so Korean sorts before kana.
  return isPureAscii(lower)
    ? lower
    : lower
        .normalize('NFD')
        .replace(ACCENT_MARKS, '')
        .replace(NON_HANGUL_RUNS, (run) => run.normalize('NFC'))
}

function codePointLength(code: number): number {
  return code > 0xffff ? 2 : 1
}

/** Code-point order; plain `<` on strings compares UTF-16 units, which misplaces astral characters. */
export function compareCodePoints(left: string, right: string): number {
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    const a = left.codePointAt(i) ?? 0
    const b = right.codePointAt(j) ?? 0
    if (a !== b) {
      return a < b ? -1 : 1
    }
    i += codePointLength(a)
    j += codePointLength(b)
  }
  return i < left.length ? 1 : j < right.length ? -1 : 0
}

function digitRunEnd(text: string, start: number): number {
  let end = start
  while (end < text.length && isAsciiDigit(text.charCodeAt(end))) {
    end++
  }
  return end
}

function skipLeadingZeros(text: string, start: number, end: number): number {
  let index = start
  while (index < end - 1 && text.charCodeAt(index) === DIGIT_0) {
    index++
  }
  return index
}

/** Digit runs compare as numbers ("w2" < "w10"); everything else by code point. */
function compareNatural(left: string, right: string): number {
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    const a = left.codePointAt(i) ?? 0
    const b = right.codePointAt(j) ?? 0
    if (isAsciiDigit(a) && isAsciiDigit(b)) {
      const leftEnd = digitRunEnd(left, i)
      const rightEnd = digitRunEnd(right, j)
      const leftStart = skipLeadingZeros(left, i, leftEnd)
      const rightStart = skipLeadingZeros(right, j, rightEnd)
      const lengthDelta = leftEnd - leftStart - (rightEnd - rightStart)
      if (lengthDelta !== 0) {
        return lengthDelta < 0 ? -1 : 1
      }
      // Same digit count without leading zeros, so digit-wise order is numeric order.
      for (let k = 0, len = leftEnd - leftStart; k < len; k += 1) {
        const leftDigit = left.charCodeAt(leftStart + k)
        const rightDigit = right.charCodeAt(rightStart + k)
        if (leftDigit !== rightDigit) {
          return leftDigit < rightDigit ? -1 : 1
        }
      }
      i = leftEnd
      j = rightEnd
      continue
    }
    if (a !== b) {
      return a < b ? -1 : 1
    }
    i += codePointLength(a)
    j += codePointLength(b)
  }
  return i < left.length ? 1 : j < right.length ? -1 : 0
}

function compareFoldedThenCanonical(
  left: string,
  right: string,
  fold: (text: string) => string
): number {
  if (left === right) {
    return 0
  }
  return (
    compareNatural(fold(left), fold(right)) ||
    // Why: "Alpha"/"alpha", "éclair"/"eclair" and "w02"/"w2" fold equal but must still order alike.
    compareCodePoints(
      isPureAscii(left) ? left : left.normalize('NFC'),
      isPureAscii(right) ? right : right.normalize('NFC')
    )
  )
}

/** Device-independent case/accent-folded natural order, then canonical code-point ties.
 * Only canonically equal text returns zero; callers then break ties by host-qualified ID. */
export function compareSidebarText(left: string, right: string): number {
  return compareFoldedThenCanonical(left, right, foldSidebarText)
}

/** compareSidebarText that folds each string once; build one per sort, since the cache grows with it. */
export function createSidebarTextComparator(): (left: string, right: string) => number {
  let foldedByText: Map<string, string> | undefined
  const fold = (text: string): string => {
    if (isFoldedAscii(text)) {
      return text
    }
    let folded = foldedByText?.get(text)
    if (folded === undefined) {
      folded = foldSidebarText(text)
      ;(foldedByText ??= new Map()).set(text, folded)
    }
    return folded
  }
  return (left, right) => compareFoldedThenCanonical(left, right, fold)
}

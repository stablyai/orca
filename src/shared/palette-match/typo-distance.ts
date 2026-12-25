import {
  codePointWidthAt,
  isHighSurrogate,
  isLowSurrogate
} from '../text/surrogate-safe-text-slice'

export const PALETTE_TYPO_MIN_LENGTH = 4

/** Query tokens and field words carry their code-point length from parse/index time. */
type PaletteTypoText = { text: string; codePointLength: number }

function suffixesEqual(a: string, aStart: number, b: string, bStart: number): boolean {
  if (a.length - aStart !== b.length - bStart) {
    return false
  }
  for (let offset = 0; aStart + offset < a.length; offset += 1) {
    if (a.charCodeAt(aStart + offset) !== b.charCodeAt(bStart + offset)) {
      return false
    }
  }
  return true
}

/** Start of the first differing code point, backed off a shared high surrogate. */
function firstMismatchIndex(a: string, b: string): number {
  const sharedLength = Math.min(a.length, b.length)
  let index = 0
  while (index < sharedLength && a.charCodeAt(index) === b.charCodeAt(index)) {
    index += 1
  }
  if (
    index > 0 &&
    isHighSurrogate(a.charCodeAt(index - 1)) &&
    (isLowSurrogate(a.charCodeAt(index)) || isLowSurrogate(b.charCodeAt(index)))
  ) {
    return index - 1
  }
  return index
}

/** One edit is one code point, so a changed surrogate-pair letter is not a one-unit typo. */
export function isWithinOnePaletteEdit(a: PaletteTypoText, b: PaletteTypoText): boolean {
  const lengthDelta = a.codePointLength - b.codePointLength
  if (lengthDelta > 1 || lengthDelta < -1) {
    return false
  }
  if (a.text === b.text) {
    return true
  }
  const mismatch = firstMismatchIndex(a.text, b.text)
  const aNext = mismatch + codePointWidthAt(a.text, mismatch)
  const bNext = mismatch + codePointWidthAt(b.text, mismatch)
  if (lengthDelta === 0) {
    return suffixesEqual(a.text, aNext, b.text, bNext)
  }
  return lengthDelta > 0
    ? suffixesEqual(a.text, aNext, b.text, mismatch)
    : suffixesEqual(a.text, mismatch, b.text, bNext)
}

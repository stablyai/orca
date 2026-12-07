export type TextDirection = 'rtl' | 'ltr'

// Strong RTL letters (Hebrew, Arabic/Persian/Urdu, Syriac, Thaana, NKo, Samaritan, Mandaic), excluding digits.
export const RTL_LETTER_PATTERN =
  /[\u05D0-\u05EA\u05EF-\u05F2\u0620-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06EE-\u06EF\u06FA-\u06FC\u06FF\u0710-\u072F\u0750-\u077F\u0780-\u07A5\u07CA-\u07EA\u0800-\u0815\u0840-\u0858\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/
export const ANY_LETTER_PATTERN = /\p{L}/u
// Group 1 is set when the first match is an RTL letter.
const FIRST_STRONG_PATTERN = new RegExp(`(${RTL_LETTER_PATTERN.source})|\\p{L}`, 'u')

// Why: direction is read on every streamed render, so letterless text must not be scanned whole.
export const DIRECTION_SAMPLE_CHARS = 2000

/** The direction of the first letter, as `dir="auto"` picks it; undefined when there is none. */
export function firstStrongTextDirection(text: string): TextDirection | undefined {
  const match = FIRST_STRONG_PATTERN.exec(text)
  if (!match) {
    return undefined
  }
  return match[1] === undefined ? 'ltr' : 'rtl'
}

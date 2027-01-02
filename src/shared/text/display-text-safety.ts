import { BYTE_ORDER_MARK } from './byte-order-mark'

// Controls, format characters (bidi overrides, zero-width, tags) and line separators can reorder or
// hide text, so host labels and renderer pickers check and strip them with this one pattern. ZWNJ
// and ZWJ stay: Persian, Indic scripts and emoji sequences need them.
const UNSAFE_DISPLAY_CHARACTER = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const UNSAFE_DISPLAY_CHARACTERS = new RegExp(UNSAFE_DISPLAY_CHARACTER.source, 'gu')

export function isSafeDisplayText(value: string): boolean {
  return !UNSAFE_DISPLAY_CHARACTER.test(value)
}

export function stripUnsafeDisplayCharacters(value: string): string {
  return value.replace(UNSAFE_DISPLAY_CHARACTERS, '')
}

/** The characters that can reorder or hide text, as JSON writes them. */
export function escapeUnsafeDisplayCharacters(value: string): string {
  return value.replace(UNSAFE_DISPLAY_CHARACTERS, (character) =>
    character
      .split('')
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join('')
  )
}

// \s omits U+0085 (NEL), which would otherwise be stripped as a control and join words.
const LINE_SPACE_RUNS = /[\s\u0085]+/g

/** One line of plain text from another machine: breaks become spaces, hiding characters go. */
export function toSafeDisplayLine(value: string): string {
  // \s matches U+FEFF, a hiding character, so it must go before it can become a space.
  const visible = value.replaceAll(BYTE_ORDER_MARK, '')
  return stripUnsafeDisplayCharacters(visible.replace(LINE_SPACE_RUNS, ' ')).trim()
}

const UNSAFE_BLOCK_CHARACTERS = new RegExp(`(?![\\n\\t])${UNSAFE_DISPLAY_CHARACTER.source}`, 'gu')
const LINE_SEPARATORS = /\r\n|[\r\v\f\u0085\u2028\u2029]/g

/** Multi-line text from another machine for a pre-wrap block: breaks become \n, spacing stays, hiding characters go. */
export function toSafeDisplayBlock(value: string): string {
  return value.replace(LINE_SEPARATORS, '\n').replace(UNSAFE_BLOCK_CHARACTERS, '').trim()
}

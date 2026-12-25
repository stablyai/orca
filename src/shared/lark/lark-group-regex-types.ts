// Shared AST and error types for Feishu/Lark group main-chat regex triggers.

export const LARK_GROUP_REGEX_MAX_PATTERN_LENGTH = 200
export const LARK_GROUP_REGEX_MAX_REPEAT = 64

export type LarkGroupRegexErrorCode =
  | 'empty'
  | 'too_long'
  | 'invalid_syntax'
  | 'unsupported_feature'
  | 'unsafe_pattern'
  | 'matches_empty'

export type ShorthandCode = 'd' | 'D' | 'w' | 'W' | 's' | 'S'

export type CharClassItem =
  | { readonly kind: 'range'; readonly min: number; readonly max: number }
  | { readonly kind: 'shorthand'; readonly code: ShorthandCode }

export type CharMatcher =
  | { readonly kind: 'any' }
  | { readonly kind: 'literal'; readonly cp: number }
  | { readonly kind: 'shorthand'; readonly code: ShorthandCode }
  | { readonly kind: 'class'; readonly negated: boolean; readonly items: readonly CharClassItem[] }

export type AnchorKind = 'start' | 'end' | 'word_boundary' | 'non_word_boundary'

export type RegexAstNode =
  | { readonly kind: 'empty' }
  | { readonly kind: 'char'; readonly matcher: CharMatcher }
  | { readonly kind: 'anchor'; readonly anchor: AnchorKind }
  | { readonly kind: 'seq'; readonly items: readonly RegexAstNode[] }
  | { readonly kind: 'alt'; readonly branches: readonly RegexAstNode[] }
  | {
      readonly kind: 'repeat'
      readonly child: RegexAstNode
      readonly min: number
      readonly max: number | null
    }

export type ParseRegexAstResult =
  | { readonly ok: true; readonly pattern: string; readonly ast: RegexAstNode }
  | { readonly ok: false; readonly code: LarkGroupRegexErrorCode }

export class RegexCursor {
  readonly chars: number[]
  pos = 0

  constructor(source: string) {
    this.chars = Array.from(source, (ch) => ch.codePointAt(0)!)
  }

  peekChar(): string | undefined {
    const cp = this.chars[this.pos]
    return cp === undefined ? undefined : String.fromCodePoint(cp)
  }

  nextCp(): number {
    const cp = this.chars[this.pos]
    if (cp === undefined) {
      throw new RegexParseFailure('invalid_syntax')
    }
    this.pos += 1
    return cp
  }
}

export class RegexParseFailure extends Error {
  constructor(readonly code: LarkGroupRegexErrorCode) {
    super(code)
  }
}

const SIMPLE_ESCAPES: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  f: 0x0c,
  v: 0x0b,
  '0': 0x00
}
const HEX_DIGIT_RE = /^[0-9a-fA-F]+$/

export const isRegexShorthand = (ch: string): ch is ShorthandCode =>
  ch === 'd' || ch === 'D' || ch === 'w' || ch === 'W' || ch === 's' || ch === 'S'

function readHex(cursor: RegexCursor, maxLen: number, braced: boolean): number {
  if (braced) {
    cursor.pos += 1
  }
  let hex = ''
  while (
    cursor.pos < cursor.chars.length &&
    (braced ? cursor.peekChar() !== '}' : hex.length < maxLen)
  ) {
    const ch = cursor.peekChar()!
    if (!HEX_DIGIT_RE.test(ch)) {
      throw new RegexParseFailure('invalid_syntax')
    }
    hex += ch
    cursor.pos += 1
  }
  if (
    !hex ||
    hex.length > maxLen ||
    (!braced && hex.length !== maxLen) ||
    (braced && cursor.peekChar() !== '}')
  ) {
    throw new RegexParseFailure('invalid_syntax')
  }
  if (braced) {
    cursor.pos += 1
  }
  const value = Number.parseInt(hex, 16)
  if (value > 0x10ffff) {
    throw new RegexParseFailure('invalid_syntax')
  }
  return value
}

function tryReadLowSurrogateEscape(cursor: RegexCursor): number | null {
  if (
    cursor.pos + 5 >= cursor.chars.length ||
    cursor.chars[cursor.pos] !== 0x5c ||
    cursor.chars[cursor.pos + 1] !== 0x75
  ) {
    return null
  }
  const saved = cursor.pos
  cursor.pos += 2
  try {
    const low = readHex(cursor, 4, false)
    if (low >= 0xdc00 && low <= 0xdfff) {
      return low
    }
  } catch {
    // Not a valid \uXXXX escape; restore so caller handles it on the next token.
  }
  cursor.pos = saved
  return null
}

export function readRegexEscapedCodePoint(cursor: RegexCursor): number {
  const cp = cursor.nextCp()
  const ch = String.fromCodePoint(cp)
  if (ch in SIMPLE_ESCAPES) {
    return SIMPLE_ESCAPES[ch]!
  }
  if (ch === 'x') {
    return readHex(cursor, 2, false)
  }
  if (ch === 'u') {
    if (cursor.peekChar() === '{') {
      return readHex(cursor, 6, true)
    }
    const unit = readHex(cursor, 4, false)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = tryReadLowSurrogateEscape(cursor)
      if (low !== null) {
        return 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00)
      }
    }
    return unit
  }
  if (ch === 'p' || ch === 'P') {
    throw new RegexParseFailure('unsupported_feature')
  }
  return cp
}

function readClassAtom(
  cursor: RegexCursor
): { kind: 'cp'; cp: number } | { kind: 'shorthand'; code: ShorthandCode } {
  if (cursor.peekChar() !== '\\') {
    return { kind: 'cp', cp: cursor.nextCp() }
  }
  cursor.pos += 1
  const ch = cursor.peekChar()
  if (ch === undefined) {
    throw new RegexParseFailure('invalid_syntax')
  }
  if (isRegexShorthand(ch)) {
    cursor.pos += 1
    return { kind: 'shorthand', code: ch }
  }
  if (ch === 'b') {
    cursor.pos += 1
    return { kind: 'cp', cp: 0x08 }
  }
  return { kind: 'cp', cp: readRegexEscapedCodePoint(cursor) }
}

export function parseRegexCharClass(cursor: RegexCursor): Extract<CharMatcher, { kind: 'class' }> {
  cursor.pos += 1
  const negated = cursor.peekChar() === '^'
  if (negated) {
    cursor.pos += 1
  }
  const items: CharClassItem[] = []
  while (cursor.pos < cursor.chars.length && cursor.peekChar() !== ']') {
    const first = readClassAtom(cursor)
    if (cursor.peekChar() === '-' && cursor.chars[cursor.pos + 1] !== 0x5d) {
      if (first.kind !== 'cp') {
        throw new RegexParseFailure('invalid_syntax')
      }
      cursor.pos += 1
      const second = readClassAtom(cursor)
      if (second.kind !== 'cp' || second.cp < first.cp) {
        throw new RegexParseFailure('invalid_syntax')
      }
      items.push({ kind: 'range', min: first.cp, max: second.cp })
    } else {
      items.push(
        first.kind === 'cp'
          ? { kind: 'range', min: first.cp, max: first.cp }
          : { kind: 'shorthand', code: first.code }
      )
    }
  }
  if (cursor.peekChar() !== ']' || items.length === 0) {
    throw new RegexParseFailure('invalid_syntax')
  }
  cursor.pos += 1
  return { kind: 'class', negated, items }
}

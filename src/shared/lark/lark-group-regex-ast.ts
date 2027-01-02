// Safe regex AST parser for Feishu/Lark group main-chat triggers.
import { isLarkGroupRegexAstSafe } from './lark-group-regex-safety'
import {
  isRegexShorthand,
  LARK_GROUP_REGEX_MAX_PATTERN_LENGTH,
  LARK_GROUP_REGEX_MAX_REPEAT,
  parseRegexCharClass,
  readRegexEscapedCodePoint,
  RegexCursor,
  RegexParseFailure,
  type ParseRegexAstResult,
  type RegexAstNode
} from './lark-group-regex-types'

export * from './lark-group-regex-types'

const MAX_GROUP_DEPTH = 16
const CONTROL_RE = /\p{Cc}/u

class RegexParser {
  private readonly cursor: RegexCursor
  private depth = 0

  constructor(source: string) {
    this.cursor = new RegexCursor(source)
  }

  parse(): RegexAstNode {
    const node = this.parseAlt()
    if (this.cursor.pos !== this.cursor.chars.length) {
      throw new RegexParseFailure('invalid_syntax')
    }
    return node
  }

  private parseAlt(): RegexAstNode {
    const branches: RegexAstNode[] = [this.parseSeq()]
    while (this.cursor.peekChar() === '|') {
      this.cursor.pos += 1
      branches.push(this.parseSeq())
    }
    return branches.length === 1 ? branches[0]! : { kind: 'alt', branches }
  }

  private parseSeq(): RegexAstNode {
    const items: RegexAstNode[] = []
    while (this.cursor.pos < this.cursor.chars.length) {
      const ch = this.cursor.peekChar()
      if (ch === '|' || ch === ')') {
        break
      }
      items.push(this.parseQuantified())
    }
    return items.length === 0
      ? { kind: 'empty' }
      : items.length === 1
        ? items[0]!
        : { kind: 'seq', items }
  }

  private parseQuantified(): RegexAstNode {
    const atom = this.parseAtom()
    const ch = this.cursor.peekChar()
    let bounds: { min: number; max: number | null } | null = null
    if (ch === '*' || ch === '+' || ch === '?') {
      this.cursor.pos += 1
      bounds = { min: ch === '+' ? 1 : 0, max: ch === '?' ? 1 : null }
    } else if (ch === '{') {
      bounds = this.tryParseBraceQuantifier()
    }
    if (!bounds) {
      return atom
    }
    if (this.cursor.peekChar() === '?') {
      this.cursor.pos += 1
    }
    const after = this.cursor.peekChar()
    if (
      after === '*' ||
      after === '+' ||
      after === '?' ||
      (after === '{' && this.tryParseBraceQuantifier() !== null)
    ) {
      throw new RegexParseFailure('invalid_syntax')
    }
    if (
      atom.kind === 'anchor' ||
      atom.kind === 'empty' ||
      bounds.min > LARK_GROUP_REGEX_MAX_REPEAT ||
      (bounds.max !== null && bounds.max > LARK_GROUP_REGEX_MAX_REPEAT)
    ) {
      throw new RegexParseFailure('unsafe_pattern')
    }
    return { kind: 'repeat', child: atom, min: bounds.min, max: bounds.max }
  }

  private tryParseBraceQuantifier(): { min: number; max: number | null } | null {
    const saved = this.cursor.pos
    this.cursor.pos += 1
    const minText = this.readAsciiDigits()
    if (!minText) {
      this.cursor.pos = saved
      return null
    }
    let max: number | null = Number.parseInt(minText, 10)
    if (this.cursor.peekChar() === ',') {
      this.cursor.pos += 1
      const maxText = this.readAsciiDigits()
      max = maxText ? Number.parseInt(maxText, 10) : null
    }
    if (this.cursor.peekChar() !== '}') {
      this.cursor.pos = saved
      return null
    }
    this.cursor.pos += 1
    const min = Number.parseInt(minText, 10)
    if (max !== null && max < min) {
      throw new RegexParseFailure('invalid_syntax')
    }
    return { min, max }
  }

  private readAsciiDigits(): string {
    let out = ''
    while (
      this.cursor.pos < this.cursor.chars.length &&
      this.cursor.chars[this.cursor.pos]! >= 0x30 &&
      this.cursor.chars[this.cursor.pos]! <= 0x39
    ) {
      out += String.fromCodePoint(this.cursor.chars[this.cursor.pos]!)
      this.cursor.pos += 1
    }
    return out
  }

  private parseAtom(): RegexAstNode {
    const ch = this.cursor.peekChar()
    if (ch === undefined || ch === '*' || ch === '+' || ch === '?') {
      throw new RegexParseFailure('invalid_syntax')
    }
    if (ch === '^' || ch === '$') {
      this.cursor.pos += 1
      return { kind: 'anchor', anchor: ch === '^' ? 'start' : 'end' }
    }
    if (ch === '.') {
      this.cursor.pos += 1
      return { kind: 'char', matcher: { kind: 'any' } }
    }
    if (ch === '(') {
      return this.parseGroup()
    }
    if (ch === '[') {
      return { kind: 'char', matcher: parseRegexCharClass(this.cursor) }
    }
    return ch === '\\'
      ? this.parseEscapeAtom()
      : { kind: 'char', matcher: { kind: 'literal', cp: this.cursor.nextCp() } }
  }

  private parseGroup(): RegexAstNode {
    this.cursor.pos += 1
    this.depth += 1
    if (this.depth > MAX_GROUP_DEPTH) {
      throw new RegexParseFailure('unsafe_pattern')
    }
    if (this.cursor.peekChar() === '?') {
      this.cursor.pos += 1
      const tag = this.cursor.peekChar()
      if (tag === ':') {
        this.cursor.pos += 1
      } else {
        throw new RegexParseFailure(tag === undefined ? 'invalid_syntax' : 'unsupported_feature')
      }
    }
    const inner = this.parseAlt()
    if (this.cursor.peekChar() !== ')') {
      throw new RegexParseFailure('invalid_syntax')
    }
    this.cursor.pos += 1
    this.depth -= 1
    return inner
  }

  private parseEscapeAtom(): RegexAstNode {
    this.cursor.pos += 1
    const ch = this.cursor.peekChar()
    if (ch === undefined) {
      throw new RegexParseFailure('invalid_syntax')
    }
    if (ch === 'b' || ch === 'B') {
      this.cursor.pos += 1
      return { kind: 'anchor', anchor: ch === 'b' ? 'word_boundary' : 'non_word_boundary' }
    }
    if ((ch >= '1' && ch <= '9') || ch === 'k') {
      throw new RegexParseFailure('unsupported_feature')
    }
    if (isRegexShorthand(ch)) {
      this.cursor.pos += 1
      return { kind: 'char', matcher: { kind: 'shorthand', code: ch } }
    }
    return {
      kind: 'char',
      matcher: { kind: 'literal', cp: readRegexEscapedCodePoint(this.cursor) }
    }
  }
}

/** Parses and statically validates a Feishu/Lark group regex trigger pattern. */
export function parseLarkGroupRegexAst(raw: string): ParseRegexAstResult {
  const pattern = raw.trim()
  if (!pattern) {
    return { ok: false, code: 'empty' }
  }
  if (pattern.length > LARK_GROUP_REGEX_MAX_PATTERN_LENGTH) {
    return { ok: false, code: 'too_long' }
  }
  if (CONTROL_RE.test(pattern)) {
    return { ok: false, code: 'invalid_syntax' }
  }
  try {
    const ast = new RegexParser(pattern).parse()
    return isLarkGroupRegexAstSafe(ast)
      ? { ok: true, pattern, ast }
      : { ok: false, code: 'unsafe_pattern' }
  } catch (error) {
    return { ok: false, code: error instanceof RegexParseFailure ? error.code : 'invalid_syntax' }
  }
}

// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import {
  classifyWordToken,
  isUnknownContentCharacter,
  scanEscapedString
} from './jsonc-string-escape'
import {
  SCAN_ERROR_NONE,
  SCAN_ERROR_UNEXPECTED_END_OF_COMMENT,
  SCAN_ERROR_UNEXPECTED_END_OF_NUMBER,
  SCAN_ERROR_UNEXPECTED_END_OF_STRING,
  SYNTAX_BLOCK_COMMENT,
  SYNTAX_CLOSE_BRACE,
  SYNTAX_CLOSE_BRACKET,
  SYNTAX_COLON,
  SYNTAX_COMMA,
  SYNTAX_EOF,
  SYNTAX_LINE_BREAK,
  SYNTAX_LINE_COMMENT,
  SYNTAX_NUMERIC,
  SYNTAX_OPEN_BRACE,
  SYNTAX_OPEN_BRACKET,
  SYNTAX_STRING,
  SYNTAX_TRIVIA,
  SYNTAX_UNKNOWN,
  type JSONScanner,
  type ScanErrorCode,
  type SyntaxKindCode
} from './jsonc-types'

function isWhiteSpace(ch: number): boolean {
  return ch === 0x20 || ch === 0x09
}

function isLineBreak(ch: number): boolean {
  return ch === 0x0a || ch === 0x0d
}

function isDigit(ch: number): boolean {
  return ch >= 0x30 && ch <= 0x39
}

export class JsoncScanner implements JSONScanner {
  readonly text: string
  readonly len: number
  readonly ignoreTrivia: boolean
  pos = 0
  tokenOffset = 0
  token: SyntaxKindCode = SYNTAX_UNKNOWN
  lineNumber = 0
  lineStartOffset = 0
  tokenLineStartOffset = 0
  prevTokenLineStartOffset = 0
  scanError: ScanErrorCode = SCAN_ERROR_NONE
  // Lazy token value: monomorphic `string` + `boolean` avoids union boxing in AOT.
  private cachedValue = ''
  private hasCachedValue = true
  valStart = 0
  valEnd = 0
  private numSimpleInt = false

  constructor(text: string, ignoreTrivia: boolean) {
    this.text = text
    this.len = text.length
    this.ignoreTrivia = ignoreTrivia
  }

  setPosition(newPosition: number): void {
    this.pos = newPosition
    this.cachedValue = ''
    this.hasCachedValue = true
    this.valStart = 0
    this.valEnd = 0
    this.tokenOffset = 0
    this.token = SYNTAX_UNKNOWN
    this.scanError = SCAN_ERROR_NONE
  }

  getPosition(): number {
    return this.pos
  }

  getToken(): SyntaxKindCode {
    return this.token
  }

  getTokenValue(): string {
    if (!this.hasCachedValue) {
      this.cachedValue = this.text.slice(this.valStart, this.valEnd)
      this.hasCachedValue = true
    }
    return this.cachedValue
  }

  getTokenOffset(): number {
    return this.tokenOffset
  }

  getTokenLength(): number {
    return this.pos - this.tokenOffset
  }

  getTokenStartLine(): number {
    return this.lineStartOffset
  }

  getTokenStartCharacter(): number {
    return this.tokenOffset - this.prevTokenLineStartOffset
  }

  getTokenError(): ScanErrorCode {
    return this.scanError
  }

  /** Parse the current `NumericLiteral` without allocating a substring on 1..15-digit integers. */
  readNumericValue(): number {
    const start = this.valStart
    const end = this.valEnd
    if (this.numSimpleInt) {
      const s = this.text
      const neg = s.charCodeAt(start) === 0x2d
      const digitsStart = neg ? start + 1 : start
      const count = end - digitsStart
      if (count > 0 && count <= 15) {
        let value = 0
        for (let i = digitsStart; i < end; i++) {
          value = value * 10 + (s.charCodeAt(i) - 0x30)
        }
        return neg ? (value === 0 ? -0 : -value) : value
      }
    }
    return Number(this.getTokenValue())
  }

  scan(): SyntaxKindCode {
    return this.ignoreTrivia ? this.scanNextNonTrivia() : this.scanNext()
  }

  private scanNextNonTrivia(): SyntaxKindCode {
    let result: SyntaxKindCode
    do {
      result = this.scanNext()
    } while (result >= SYNTAX_LINE_COMMENT && result <= SYNTAX_TRIVIA)
    return result
  }

  private scanNumber(numStart: number): void {
    const text = this.text
    const len = this.len
    let p = this.pos
    let simpleInt = true

    if (text.charCodeAt(p) === 0x30) {
      p++
    } else {
      p++
      while (p < len && isDigit(text.charCodeAt(p))) {
        p++
      }
    }
    if (p < len && text.charCodeAt(p) === 0x2e) {
      simpleInt = false
      p++
      if (p < len && isDigit(text.charCodeAt(p))) {
        p++
        while (p < len && isDigit(text.charCodeAt(p))) {
          p++
        }
      } else {
        this.scanError = SCAN_ERROR_UNEXPECTED_END_OF_NUMBER
        this.pos = p
        this.hasCachedValue = false
        this.valStart = numStart
        this.valEnd = p
        this.numSimpleInt = false
        return
      }
    }
    let end = p
    if (p < len) {
      const exp = text.charCodeAt(p)
      if (exp === 0x45 || exp === 0x65) {
        simpleInt = false
        p++
        if (p < len) {
          const sign = text.charCodeAt(p)
          if (sign === 0x2b || sign === 0x2d) {
            p++
          }
        }
        if (p < len && isDigit(text.charCodeAt(p))) {
          p++
          while (p < len && isDigit(text.charCodeAt(p))) {
            p++
          }
          end = p
        } else {
          this.scanError = SCAN_ERROR_UNEXPECTED_END_OF_NUMBER
        }
      }
    }
    this.pos = p
    this.hasCachedValue = false
    this.valStart = numStart
    this.valEnd = end
    this.numSimpleInt = simpleInt
  }

  private scanString(): void {
    const text = this.text
    const len = this.len
    let p = this.pos
    const fastStart = p

    // Fast path for unescaped, control-free strings (no rope concatenation).
    while (p < len) {
      const ch = text.charCodeAt(p)
      if (ch === 0x22) {
        this.pos = p + 1
        this.hasCachedValue = false
        this.valStart = fastStart
        this.valEnd = p
        return
      }
      if (ch === 0x5c || ch < 0x20) {
        break
      }
      p++
    }
    if (p >= len) {
      this.pos = p
      this.scanError = SCAN_ERROR_UNEXPECTED_END_OF_STRING
      this.hasCachedValue = false
      this.valStart = fastStart
      this.valEnd = p
      return
    }

    const escaped = scanEscapedString(text, len, fastStart, p)
    this.pos = escaped.pos
    this.cachedValue = escaped.value
    this.hasCachedValue = true
    this.scanError = escaped.scanError
  }

  private scanSlash(start: number, trackLines: boolean): SyntaxKindCode {
    const text = this.text
    const len = this.len
    let p = start
    if (p + 1 < len && text.charCodeAt(p + 1) === 0x2f) {
      p += 2
      while (p < len && !isLineBreak(text.charCodeAt(p))) {
        p++
      }
      this.pos = p
      this.hasCachedValue = false
      this.valStart = start
      this.valEnd = p
      this.token = SYNTAX_LINE_COMMENT
      return SYNTAX_LINE_COMMENT
    }
    if (p + 1 < len && text.charCodeAt(p + 1) === 0x2a) {
      p += 2
      const safeLength = len - 1
      let commentClosed = false
      while (p < safeLength) {
        const ch = text.charCodeAt(p)
        if (ch === 0x2a && text.charCodeAt(p + 1) === 0x2f) {
          p += 2
          commentClosed = true
          break
        }
        p++
        if (trackLines && isLineBreak(ch)) {
          if (ch === 0x0d && p < len && text.charCodeAt(p) === 0x0a) {
            p++
          }
          this.lineNumber++
          this.tokenLineStartOffset = p
        }
      }
      if (!commentClosed) {
        if (p < len) {
          p++
        }
        this.scanError = SCAN_ERROR_UNEXPECTED_END_OF_COMMENT
      }
      this.pos = p
      this.hasCachedValue = false
      this.valStart = start
      this.valEnd = p
      this.token = SYNTAX_BLOCK_COMMENT
      return SYNTAX_BLOCK_COMMENT
    }
    this.pos = p + 1
    this.hasCachedValue = false
    this.valStart = p
    this.valEnd = p + 1
    this.token = SYNTAX_UNKNOWN
    return SYNTAX_UNKNOWN
  }

  private scanWordOrUnknown(start: number, initialCode: number): SyntaxKindCode {
    const text = this.text
    const len = this.len
    let p = start
    let code = initialCode
    while (p < len && isUnknownContentCharacter(code)) {
      p++
      code = p < len ? text.charCodeAt(p) : 0
    }
    const tokLen = p - start
    if (tokLen > 0) {
      this.pos = p
      this.hasCachedValue = false
      this.valStart = start
      this.valEnd = p
      const kind = classifyWordToken(text, start, tokLen)
      this.token = kind
      return kind
    }
    this.pos = p + 1
    this.hasCachedValue = false
    this.valStart = p
    this.valEnd = p + 1
    this.token = SYNTAX_UNKNOWN
    return SYNTAX_UNKNOWN
  }

  private scanTokenAt(p: number, code: number, trackLines: boolean): SyntaxKindCode {
    switch (code) {
      case 0x7b:
        this.pos = p + 1
        this.token = SYNTAX_OPEN_BRACE
        return SYNTAX_OPEN_BRACE
      case 0x7d:
        this.pos = p + 1
        this.token = SYNTAX_CLOSE_BRACE
        return SYNTAX_CLOSE_BRACE
      case 0x5b:
        this.pos = p + 1
        this.token = SYNTAX_OPEN_BRACKET
        return SYNTAX_OPEN_BRACKET
      case 0x5d:
        this.pos = p + 1
        this.token = SYNTAX_CLOSE_BRACKET
        return SYNTAX_CLOSE_BRACKET
      case 0x3a:
        this.pos = p + 1
        this.token = SYNTAX_COLON
        return SYNTAX_COLON
      case 0x2c:
        this.pos = p + 1
        this.token = SYNTAX_COMMA
        return SYNTAX_COMMA
      case 0x22:
        this.pos = p + 1
        this.scanString()
        this.token = SYNTAX_STRING
        return SYNTAX_STRING
      case 0x2f:
        return this.scanSlash(p, trackLines)
      case 0x2d: {
        const numStart = p
        const next = p + 1
        if (next === this.len || !isDigit(this.text.charCodeAt(next))) {
          this.pos = next
          this.cachedValue = '-'
          this.hasCachedValue = true
          this.token = SYNTAX_UNKNOWN
          return SYNTAX_UNKNOWN
        }
        this.pos = next
        this.scanNumber(numStart)
        this.token = SYNTAX_NUMERIC
        return SYNTAX_NUMERIC
      }
      case 0x30:
      case 0x31:
      case 0x32:
      case 0x33:
      case 0x34:
      case 0x35:
      case 0x36:
      case 0x37:
      case 0x38:
      case 0x39:
        this.pos = p
        this.scanNumber(p)
        this.token = SYNTAX_NUMERIC
        return SYNTAX_NUMERIC
      default:
        return this.scanWordOrUnknown(p, code)
    }
  }

  /** Fast path for parsers that never read line/column: skips whitespace/newlines in one tight loop. */
  scanNonWhitespace(): SyntaxKindCode {
    const text = this.text
    const len = this.len
    let p = this.pos
    while (p < len) {
      const ch = text.charCodeAt(p)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        p++
      } else {
        this.cachedValue = ''
        this.hasCachedValue = true
        this.scanError = SCAN_ERROR_NONE
        this.tokenOffset = p
        return this.scanTokenAt(p, ch, false)
      }
    }
    this.pos = len
    this.cachedValue = ''
    this.hasCachedValue = true
    this.scanError = SCAN_ERROR_NONE
    this.tokenOffset = len
    this.token = SYNTAX_EOF
    return SYNTAX_EOF
  }

  /** Fast path for `visit`: skips whitespace/newlines while maintaining exact line/column offsets. */
  scanNonWhitespaceWithLines(): SyntaxKindCode {
    const text = this.text
    const len = this.len
    let p = this.pos
    let line = this.lineNumber
    let lineStart = this.tokenLineStartOffset
    while (p < len) {
      const ch = text.charCodeAt(p)
      if (ch === 0x20 || ch === 0x09) {
        p++
      } else if (ch === 0x0a) {
        p++
        line++
        lineStart = p
      } else if (ch === 0x0d) {
        p++
        if (p < len && text.charCodeAt(p) === 0x0a) {
          p++
        }
        line++
        lineStart = p
      } else {
        this.lineNumber = line
        this.lineStartOffset = line
        this.tokenLineStartOffset = lineStart
        this.prevTokenLineStartOffset = lineStart
        this.cachedValue = ''
        this.hasCachedValue = true
        this.scanError = SCAN_ERROR_NONE
        this.tokenOffset = p
        return this.scanTokenAt(p, ch, true)
      }
    }
    this.pos = len
    this.lineNumber = line
    this.lineStartOffset = line
    this.tokenLineStartOffset = lineStart
    this.prevTokenLineStartOffset = lineStart
    this.cachedValue = ''
    this.hasCachedValue = true
    this.scanError = SCAN_ERROR_NONE
    this.tokenOffset = len
    this.token = SYNTAX_EOF
    return SYNTAX_EOF
  }

  scanNext(): SyntaxKindCode {
    const text = this.text
    const len = this.len
    this.cachedValue = ''
    this.hasCachedValue = true
    this.scanError = SCAN_ERROR_NONE
    this.tokenOffset = this.pos
    this.lineStartOffset = this.lineNumber
    this.prevTokenLineStartOffset = this.tokenLineStartOffset

    if (this.pos >= len) {
      this.tokenOffset = len
      this.token = SYNTAX_EOF
      return SYNTAX_EOF
    }

    let p = this.pos
    const code = text.charCodeAt(p)

    if (isWhiteSpace(code)) {
      const start = p
      do {
        p++
      } while (p < len && isWhiteSpace(text.charCodeAt(p)))
      this.pos = p
      this.hasCachedValue = false
      this.valStart = start
      this.valEnd = p
      this.token = SYNTAX_TRIVIA
      return SYNTAX_TRIVIA
    }

    if (isLineBreak(code)) {
      const start = p
      p++
      if (code === 0x0d && p < len && text.charCodeAt(p) === 0x0a) {
        p++
      }
      this.pos = p
      this.lineNumber++
      this.tokenLineStartOffset = p
      this.hasCachedValue = false
      this.valStart = start
      this.valEnd = p
      this.token = SYNTAX_LINE_BREAK
      return SYNTAX_LINE_BREAK
    }

    return this.scanTokenAt(p, code, true)
  }
}

export function createScanner(text: string, ignoreTrivia = false): JSONScanner {
  return new JsoncScanner(text, ignoreTrivia)
}

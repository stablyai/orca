// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import { JsoncScanner } from './jsonc-scanner'
import { mapScanError } from './jsonc-tree-queries'
import {
  PARSE_ERROR_CLOSE_BRACE_EXPECTED,
  PARSE_ERROR_CLOSE_BRACKET_EXPECTED,
  PARSE_ERROR_COLON_EXPECTED,
  PARSE_ERROR_COMMA_EXPECTED,
  PARSE_ERROR_END_OF_FILE_EXPECTED,
  PARSE_ERROR_INVALID_COMMENT_TOKEN,
  PARSE_ERROR_INVALID_NUMBER_FORMAT,
  PARSE_ERROR_INVALID_SYMBOL,
  PARSE_ERROR_PROPERTY_NAME_EXPECTED,
  PARSE_ERROR_VALUE_EXPECTED,
  SCAN_ERROR_NONE,
  SYNTAX_BLOCK_COMMENT,
  SYNTAX_CLOSE_BRACE,
  SYNTAX_CLOSE_BRACKET,
  SYNTAX_COLON,
  SYNTAX_COMMA,
  SYNTAX_EOF,
  SYNTAX_FALSE,
  SYNTAX_LINE_BREAK,
  SYNTAX_LINE_COMMENT,
  SYNTAX_NULL,
  SYNTAX_NUMERIC,
  SYNTAX_OPEN_BRACE,
  SYNTAX_OPEN_BRACKET,
  SYNTAX_STRING,
  SYNTAX_TRIVIA,
  SYNTAX_TRUE,
  SYNTAX_UNKNOWN,
  type JSONPath,
  type JSONVisitor,
  type ParseErrorCodeValue,
  type ParseOptions,
  type SyntaxKindCode
} from './jsonc-types'

const DEFAULT_OPTIONS: ParseOptions = { allowTrailingComma: false }

class JsoncVisitorDriver {
  readonly scanner: JsoncScanner
  readonly disallowComments: boolean
  readonly allowTrailingComma: boolean
  readonly trackPath: boolean
  readonly onObjectBegin: JSONVisitor['onObjectBegin']
  readonly onObjectProperty: JSONVisitor['onObjectProperty']
  readonly onObjectEnd: JSONVisitor['onObjectEnd']
  readonly onArrayBegin: JSONVisitor['onArrayBegin']
  readonly onArrayEnd: JSONVisitor['onArrayEnd']
  readonly onLiteralValue: JSONVisitor['onLiteralValue']
  readonly onSeparator: JSONVisitor['onSeparator']
  readonly onComment: JSONVisitor['onComment']
  readonly onError: JSONVisitor['onError']
  readonly jsonPath: JSONPath = []
  readonly supplyPath: () => JSONPath
  suppressed = 0

  constructor(text: string, visitor: JSONVisitor, options: ParseOptions) {
    this.scanner = new JsoncScanner(text, false)
    this.disallowComments = Boolean(options?.disallowComments)
    this.allowTrailingComma = Boolean(options?.allowTrailingComma)
    this.onObjectBegin = visitor.onObjectBegin
    this.onObjectProperty = visitor.onObjectProperty
    this.onObjectEnd = visitor.onObjectEnd
    this.onArrayBegin = visitor.onArrayBegin
    this.onArrayEnd = visitor.onArrayEnd
    this.onLiteralValue = visitor.onLiteralValue
    this.onSeparator = visitor.onSeparator
    this.onComment = visitor.onComment
    this.onError = visitor.onError
    this.trackPath = Boolean(
      this.onObjectBegin || this.onObjectProperty || this.onArrayBegin || this.onLiteralValue
    )
    this.supplyPath = () => this.jsonPath.slice()
  }

  private emitError(error: ParseErrorCodeValue): void {
    const fn = this.onError
    if (this.suppressed === 0 && fn) {
      const sc = this.scanner
      fn(
        error,
        sc.tokenOffset,
        sc.pos - sc.tokenOffset,
        sc.lineStartOffset,
        sc.tokenOffset - sc.prevTokenLineStartOffset
      )
    }
  }

  private emitLiteral(value: unknown): void {
    const fn = this.onLiteralValue
    if (this.suppressed === 0 && fn) {
      const sc = this.scanner
      fn(
        value,
        sc.tokenOffset,
        sc.pos - sc.tokenOffset,
        sc.lineStartOffset,
        sc.tokenOffset - sc.prevTokenLineStartOffset,
        this.supplyPath
      )
    }
  }

  private scanNext(): SyntaxKindCode {
    const sc = this.scanner
    const onComment = this.onComment
    while (true) {
      const token = sc.scanNonWhitespaceWithLines()
      if (sc.scanError !== SCAN_ERROR_NONE) {
        const mapped = mapScanError(sc.scanError, this.disallowComments)
        if (mapped !== 0) {
          this.emitError(mapped)
        }
      }
      if (token === SYNTAX_LINE_COMMENT || token === SYNTAX_BLOCK_COMMENT) {
        if (this.disallowComments) {
          this.emitError(PARSE_ERROR_INVALID_COMMENT_TOKEN)
        } else if (this.suppressed === 0 && onComment) {
          onComment(
            sc.tokenOffset,
            sc.pos - sc.tokenOffset,
            sc.lineStartOffset,
            sc.tokenOffset - sc.prevTokenLineStartOffset
          )
        }
        continue
      }
      if (token === SYNTAX_UNKNOWN) {
        this.emitError(PARSE_ERROR_INVALID_SYMBOL)
        continue
      }
      return token
    }
  }

  private handleError(
    error: ParseErrorCodeValue,
    skipAfter: SyntaxKindCode | 0 = 0,
    skipUntil1: SyntaxKindCode | 0 = 0,
    skipUntil2: SyntaxKindCode | 0 = 0
  ): void {
    this.emitError(error)
    if (skipAfter !== 0 || skipUntil1 !== 0) {
      let token = this.scanner.token
      while (token !== SYNTAX_EOF) {
        if (skipAfter !== 0 && token === skipAfter) {
          this.scanNext()
          break
        }
        if (token === skipUntil1 || token === skipUntil2) {
          break
        }
        token = this.scanNext()
      }
    }
  }

  private parseProperty(): boolean {
    const sc = this.scanner
    if (sc.token !== SYNTAX_STRING) {
      this.handleError(PARSE_ERROR_PROPERTY_NAME_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
      return false
    }
    if (this.trackPath) {
      const name = sc.getTokenValue()
      const onProp = this.onObjectProperty
      if (this.suppressed === 0 && onProp) {
        onProp(
          name,
          sc.tokenOffset,
          sc.pos - sc.tokenOffset,
          sc.lineStartOffset,
          sc.tokenOffset - sc.prevTokenLineStartOffset,
          this.supplyPath
        )
      }
      this.jsonPath.push(name)
    }
    if (this.scanNext() === SYNTAX_COLON) {
      const onSep = this.onSeparator
      if (this.suppressed === 0 && onSep) {
        onSep(
          ':',
          sc.tokenOffset,
          sc.pos - sc.tokenOffset,
          sc.lineStartOffset,
          sc.tokenOffset - sc.prevTokenLineStartOffset
        )
      }
      this.scanNext()
      if (!this.parseValue()) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
      }
    } else {
      this.handleError(PARSE_ERROR_COLON_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
    }
    if (this.trackPath) {
      this.jsonPath.pop()
    }
    return true
  }

  private parseObject(): boolean {
    const sc = this.scanner
    if (this.suppressed > 0) {
      this.suppressed++
    } else {
      const onBegin = this.onObjectBegin
      if (
        onBegin &&
        onBegin(
          sc.tokenOffset,
          sc.pos - sc.tokenOffset,
          sc.lineStartOffset,
          sc.tokenOffset - sc.prevTokenLineStartOffset,
          this.supplyPath
        ) === false
      ) {
        this.suppressed = 1
      }
    }
    this.scanNext()
    let needsComma = false
    const onSep = this.onSeparator
    while (sc.token !== SYNTAX_CLOSE_BRACE && sc.token !== SYNTAX_EOF) {
      if (sc.token === SYNTAX_COMMA) {
        if (!needsComma) {
          this.handleError(PARSE_ERROR_VALUE_EXPECTED)
        }
        if (this.suppressed === 0 && onSep) {
          onSep(
            ',',
            sc.tokenOffset,
            sc.pos - sc.tokenOffset,
            sc.lineStartOffset,
            sc.tokenOffset - sc.prevTokenLineStartOffset
          )
        }
        if (this.scanNext() === SYNTAX_CLOSE_BRACE && this.allowTrailingComma) {
          break
        }
      } else if (needsComma) {
        this.handleError(PARSE_ERROR_COMMA_EXPECTED)
      }
      if (!this.parseProperty()) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
      }
      needsComma = true
    }
    if (this.suppressed > 0) {
      this.suppressed--
    }
    const onEnd = this.onObjectEnd
    if (this.suppressed === 0 && onEnd) {
      onEnd(
        sc.tokenOffset,
        sc.pos - sc.tokenOffset,
        sc.lineStartOffset,
        sc.tokenOffset - sc.prevTokenLineStartOffset
      )
    }
    if (sc.token !== SYNTAX_CLOSE_BRACE) {
      this.handleError(PARSE_ERROR_CLOSE_BRACE_EXPECTED, SYNTAX_CLOSE_BRACE)
    } else {
      this.scanNext()
    }
    return true
  }

  private parseArray(): boolean {
    const sc = this.scanner
    if (this.suppressed > 0) {
      this.suppressed++
    } else {
      const onBegin = this.onArrayBegin
      if (
        onBegin &&
        onBegin(
          sc.tokenOffset,
          sc.pos - sc.tokenOffset,
          sc.lineStartOffset,
          sc.tokenOffset - sc.prevTokenLineStartOffset,
          this.supplyPath
        ) === false
      ) {
        this.suppressed = 1
      }
    }
    this.scanNext()
    let arrayIndex = 0
    let needsComma = false
    const onSep = this.onSeparator
    const trackPath = this.trackPath
    while (sc.token !== SYNTAX_CLOSE_BRACKET && sc.token !== SYNTAX_EOF) {
      if (sc.token === SYNTAX_COMMA) {
        if (!needsComma) {
          this.handleError(PARSE_ERROR_VALUE_EXPECTED)
        }
        if (this.suppressed === 0 && onSep) {
          onSep(
            ',',
            sc.tokenOffset,
            sc.pos - sc.tokenOffset,
            sc.lineStartOffset,
            sc.tokenOffset - sc.prevTokenLineStartOffset
          )
        }
        if (this.scanNext() === SYNTAX_CLOSE_BRACKET && this.allowTrailingComma) {
          break
        }
      } else if (needsComma) {
        this.handleError(PARSE_ERROR_COMMA_EXPECTED)
      }
      if (trackPath) {
        if (arrayIndex === 0) {
          this.jsonPath.push(0)
        } else {
          this.jsonPath[this.jsonPath.length - 1] = arrayIndex
        }
      }
      arrayIndex++
      if (!this.parseValue()) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACKET, SYNTAX_COMMA)
      }
      needsComma = true
    }
    if (this.suppressed > 0) {
      this.suppressed--
    }
    const onEnd = this.onArrayEnd
    if (this.suppressed === 0 && onEnd) {
      onEnd(
        sc.tokenOffset,
        sc.pos - sc.tokenOffset,
        sc.lineStartOffset,
        sc.tokenOffset - sc.prevTokenLineStartOffset
      )
    }
    if (trackPath && arrayIndex > 0) {
      this.jsonPath.pop()
    }
    if (sc.token !== SYNTAX_CLOSE_BRACKET) {
      this.handleError(PARSE_ERROR_CLOSE_BRACKET_EXPECTED, SYNTAX_CLOSE_BRACKET)
    } else {
      this.scanNext()
    }
    return true
  }

  private parseValue(): boolean {
    const sc = this.scanner
    switch (sc.token) {
      case SYNTAX_OPEN_BRACKET:
        return this.parseArray()
      case SYNTAX_OPEN_BRACE:
        return this.parseObject()
      case SYNTAX_STRING:
        this.emitLiteral(sc.getTokenValue())
        this.scanNext()
        return true
      case SYNTAX_NUMERIC: {
        let value = sc.readNumericValue()
        if (Number.isNaN(value)) {
          this.handleError(PARSE_ERROR_INVALID_NUMBER_FORMAT)
          value = 0
        }
        this.emitLiteral(value)
        this.scanNext()
        return true
      }
      case SYNTAX_NULL:
        this.emitLiteral(null)
        this.scanNext()
        return true
      case SYNTAX_TRUE:
        this.emitLiteral(true)
        this.scanNext()
        return true
      case SYNTAX_FALSE:
        this.emitLiteral(false)
        this.scanNext()
        return true
      case SYNTAX_CLOSE_BRACE:
      case SYNTAX_CLOSE_BRACKET:
      case SYNTAX_COMMA:
      case SYNTAX_COLON:
      case SYNTAX_LINE_COMMENT:
      case SYNTAX_BLOCK_COMMENT:
      case SYNTAX_LINE_BREAK:
      case SYNTAX_TRIVIA:
      case SYNTAX_UNKNOWN:
      case SYNTAX_EOF:
        return false
    }
  }

  run(allowEmptyContent: boolean): boolean {
    this.scanNext()
    if (this.scanner.token === SYNTAX_EOF) {
      if (allowEmptyContent) {
        return true
      }
      this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      return false
    }
    if (!this.parseValue()) {
      this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      return false
    }
    if (this.scanner.getToken() !== SYNTAX_EOF) {
      this.handleError(PARSE_ERROR_END_OF_FILE_EXPECTED)
    }
    return true
  }
}

export function visit(
  text: string,
  visitor: JSONVisitor,
  options: ParseOptions = DEFAULT_OPTIONS
): boolean {
  return new JsoncVisitorDriver(text, visitor, options).run(Boolean(options?.allowEmptyContent))
}

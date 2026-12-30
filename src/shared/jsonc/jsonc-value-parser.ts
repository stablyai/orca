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
  type ParseError,
  type ParseErrorCodeValue,
  type ParseOptions,
  type SyntaxKindCode
} from './jsonc-types'

const DEFAULT_OPTIONS: ParseOptions = { allowTrailingComma: false }

function setObjectProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key.length === 9 && key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  } else {
    target[key] = value
  }
}

/** Direct monomorphic JSONC value parser (zero visitor closures or path tracking). */
class JsoncValueParser {
  readonly scanner: JsoncScanner
  readonly errors: ParseError[]
  readonly disallowComments: boolean
  readonly allowTrailingComma: boolean

  constructor(text: string, errors: ParseError[], options: ParseOptions) {
    this.scanner = new JsoncScanner(text, false)
    this.errors = errors
    this.disallowComments = Boolean(options?.disallowComments)
    this.allowTrailingComma = Boolean(options?.allowTrailingComma)
  }

  private pushError(error: ParseErrorCodeValue): void {
    const sc = this.scanner
    this.errors.push({ error, offset: sc.tokenOffset, length: sc.pos - sc.tokenOffset })
  }

  private scanNext(): SyntaxKindCode {
    const sc = this.scanner
    while (true) {
      const token = sc.scanNonWhitespace()
      if (sc.scanError !== SCAN_ERROR_NONE) {
        const mapped = mapScanError(sc.scanError, this.disallowComments)
        if (mapped !== 0) {
          this.pushError(mapped)
        }
      }
      if (token === SYNTAX_LINE_COMMENT || token === SYNTAX_BLOCK_COMMENT) {
        if (this.disallowComments) {
          this.pushError(PARSE_ERROR_INVALID_COMMENT_TOKEN)
        }
        continue
      }
      if (token === SYNTAX_UNKNOWN) {
        this.pushError(PARSE_ERROR_INVALID_SYMBOL)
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
    this.pushError(error)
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

  private parseObject(): Record<string, unknown> {
    const obj: Record<string, unknown> = {}
    const sc = this.scanner
    this.scanNext()
    let needsComma = false
    while (sc.token !== SYNTAX_CLOSE_BRACE && sc.token !== SYNTAX_EOF) {
      if (sc.token === SYNTAX_COMMA) {
        if (!needsComma) {
          this.handleError(PARSE_ERROR_VALUE_EXPECTED)
        }
        if (this.scanNext() === SYNTAX_CLOSE_BRACE && this.allowTrailingComma) {
          break
        }
      } else if (needsComma) {
        this.handleError(PARSE_ERROR_COMMA_EXPECTED)
      }
      if (sc.token !== SYNTAX_STRING) {
        this.handleError(PARSE_ERROR_PROPERTY_NAME_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
      } else {
        const key = sc.getTokenValue()
        if (this.scanNext() === SYNTAX_COLON) {
          this.scanNext()
          if (!this.parseValueIntoObject(obj, key)) {
            this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
          }
        } else {
          this.handleError(PARSE_ERROR_COLON_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
        }
      }
      needsComma = true
    }
    if (sc.token !== SYNTAX_CLOSE_BRACE) {
      this.handleError(PARSE_ERROR_CLOSE_BRACE_EXPECTED, SYNTAX_CLOSE_BRACE)
    } else {
      this.scanNext()
    }
    return obj
  }

  private parseValueIntoObject(obj: Record<string, unknown>, key: string): boolean {
    const sc = this.scanner
    switch (sc.token) {
      case SYNTAX_STRING: {
        const v = sc.getTokenValue()
        this.scanNext()
        setObjectProperty(obj, key, v)
        return true
      }
      case SYNTAX_NUMERIC: {
        let v = sc.readNumericValue()
        if (Number.isNaN(v)) {
          this.handleError(PARSE_ERROR_INVALID_NUMBER_FORMAT)
          v = 0
        }
        this.scanNext()
        setObjectProperty(obj, key, v)
        return true
      }
      case SYNTAX_TRUE:
        this.scanNext()
        setObjectProperty(obj, key, true)
        return true
      case SYNTAX_FALSE:
        this.scanNext()
        setObjectProperty(obj, key, false)
        return true
      case SYNTAX_NULL:
        this.scanNext()
        setObjectProperty(obj, key, null)
        return true
      case SYNTAX_OPEN_BRACE:
        setObjectProperty(obj, key, this.parseObject())
        return true
      case SYNTAX_OPEN_BRACKET:
        setObjectProperty(obj, key, this.parseArray())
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

  private parseArray(): unknown[] {
    const arr: unknown[] = []
    const sc = this.scanner
    this.scanNext()
    let needsComma = false
    while (sc.token !== SYNTAX_CLOSE_BRACKET && sc.token !== SYNTAX_EOF) {
      if (sc.token === SYNTAX_COMMA) {
        if (!needsComma) {
          this.handleError(PARSE_ERROR_VALUE_EXPECTED)
        }
        if (this.scanNext() === SYNTAX_CLOSE_BRACKET && this.allowTrailingComma) {
          break
        }
      } else if (needsComma) {
        this.handleError(PARSE_ERROR_COMMA_EXPECTED)
      }
      if (!this.parseValueIntoArray(arr)) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACKET, SYNTAX_COMMA)
      }
      needsComma = true
    }
    if (sc.token !== SYNTAX_CLOSE_BRACKET) {
      this.handleError(PARSE_ERROR_CLOSE_BRACKET_EXPECTED, SYNTAX_CLOSE_BRACKET)
    } else {
      this.scanNext()
    }
    return arr
  }

  private parseValueIntoArray(arr: unknown[]): boolean {
    const sc = this.scanner
    switch (sc.token) {
      case SYNTAX_STRING:
        arr.push(sc.getTokenValue())
        this.scanNext()
        return true
      case SYNTAX_NUMERIC: {
        let v = sc.readNumericValue()
        if (Number.isNaN(v)) {
          this.handleError(PARSE_ERROR_INVALID_NUMBER_FORMAT)
          v = 0
        }
        arr.push(v)
        this.scanNext()
        return true
      }
      case SYNTAX_TRUE:
        arr.push(true)
        this.scanNext()
        return true
      case SYNTAX_FALSE:
        arr.push(false)
        this.scanNext()
        return true
      case SYNTAX_NULL:
        arr.push(null)
        this.scanNext()
        return true
      case SYNTAX_OPEN_BRACE:
        arr.push(this.parseObject())
        return true
      case SYNTAX_OPEN_BRACKET:
        arr.push(this.parseArray())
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

  parseDocument(allowEmptyContent: boolean): unknown {
    this.scanNext()
    if (this.scanner.token === SYNTAX_EOF) {
      if (!allowEmptyContent) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      }
      return undefined
    }
    const root: unknown[] = []
    if (!this.parseValueIntoArray(root)) {
      this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      return undefined
    }
    if (this.scanner.getToken() !== SYNTAX_EOF) {
      this.handleError(PARSE_ERROR_END_OF_FILE_EXPECTED)
    }
    return root[0]
  }
}

export function parse(
  text: string,
  errors: ParseError[] = [],
  options: ParseOptions = DEFAULT_OPTIONS
): unknown {
  return new JsoncValueParser(text, errors, options).parseDocument(
    Boolean(options?.allowEmptyContent)
  )
}

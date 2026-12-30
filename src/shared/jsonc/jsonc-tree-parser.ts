// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import { JsoncScanner } from './jsonc-scanner'
import { getNodeType, mapScanError } from './jsonc-tree-queries'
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
  type MutableNode,
  type Node,
  type ParseError,
  type ParseErrorCodeValue,
  type ParseOptions,
  type SyntaxKindCode
} from './jsonc-types'

const DEFAULT_OPTIONS: ParseOptions = { allowTrailingComma: false }

/** Direct monomorphic JSONC AST builder (zero visitor closures or root `delete`). */
class JsoncTreeParser {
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

  private parseObject(parent: MutableNode | undefined): MutableNode {
    const sc = this.scanner
    const children: MutableNode[] = []
    const node: MutableNode =
      parent === undefined
        ? { type: 'object', offset: sc.tokenOffset, length: -1, children }
        : { type: 'object', offset: sc.tokenOffset, length: -1, parent, children }
    this.scanNext()
    let needsComma = false
    let openProp: MutableNode | null = null

    while (sc.token !== SYNTAX_CLOSE_BRACE && sc.token !== SYNTAX_EOF) {
      if (sc.token === SYNTAX_COMMA) {
        if (!needsComma) {
          this.handleError(PARSE_ERROR_VALUE_EXPECTED)
        }
        if (openProp !== null) {
          openProp.length = sc.tokenOffset - openProp.offset
          openProp = null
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
        const keyOffset = sc.tokenOffset
        const keyLen = sc.pos - keyOffset
        const keyValue = sc.getTokenValue()
        const propChildren: MutableNode[] = []
        if (this.scanNext() === SYNTAX_COLON) {
          const propNode: MutableNode = {
            type: 'property',
            offset: keyOffset,
            length: -1,
            colonOffset: sc.tokenOffset,
            parent: node,
            children: propChildren
          }
          children.push(propNode)
          propChildren.push({
            type: 'string',
            value: keyValue,
            offset: keyOffset,
            length: keyLen,
            parent: propNode
          })
          openProp = propNode
          this.scanNext()
          const valueNode = this.parseValue(propNode)
          if (valueNode !== null) {
            propChildren.push(valueNode)
            propNode.length = valueNode.offset + valueNode.length - propNode.offset
            openProp = null
          } else {
            this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
          }
        } else {
          const propNode: MutableNode = {
            type: 'property',
            offset: keyOffset,
            length: -1,
            parent: node,
            children: propChildren
          }
          children.push(propNode)
          propChildren.push({
            type: 'string',
            value: keyValue,
            offset: keyOffset,
            length: keyLen,
            parent: propNode
          })
          openProp = propNode
          this.handleError(PARSE_ERROR_COLON_EXPECTED, 0, SYNTAX_CLOSE_BRACE, SYNTAX_COMMA)
        }
      }
      needsComma = true
    }

    const endPos = sc.pos
    if (openProp !== null) {
      openProp.length = endPos - openProp.offset
    }
    node.length = endPos - node.offset
    if (sc.token !== SYNTAX_CLOSE_BRACE) {
      this.handleError(PARSE_ERROR_CLOSE_BRACE_EXPECTED, SYNTAX_CLOSE_BRACE)
    } else {
      this.scanNext()
    }
    return node
  }

  private parseArray(parent: MutableNode | undefined): MutableNode {
    const sc = this.scanner
    const children: MutableNode[] = []
    const node: MutableNode =
      parent === undefined
        ? { type: 'array', offset: sc.tokenOffset, length: -1, children }
        : { type: 'array', offset: sc.tokenOffset, length: -1, parent, children }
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
      const item = this.parseValue(node)
      if (item !== null) {
        children.push(item)
      } else {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED, 0, SYNTAX_CLOSE_BRACKET, SYNTAX_COMMA)
      }
      needsComma = true
    }
    node.length = sc.pos - node.offset
    if (sc.token !== SYNTAX_CLOSE_BRACKET) {
      this.handleError(PARSE_ERROR_CLOSE_BRACKET_EXPECTED, SYNTAX_CLOSE_BRACKET)
    } else {
      this.scanNext()
    }
    return node
  }

  private parseValue(parent: MutableNode | undefined): MutableNode | null {
    const sc = this.scanner
    switch (sc.token) {
      case SYNTAX_OPEN_BRACKET:
        return this.parseArray(parent)
      case SYNTAX_OPEN_BRACE:
        return this.parseObject(parent)
      case SYNTAX_STRING: {
        const offset = sc.tokenOffset
        const length = sc.pos - offset
        const value = sc.getTokenValue()
        this.scanNext()
        return parent === undefined
          ? { type: 'string', offset, length, value }
          : { type: 'string', offset, length, parent, value }
      }
      case SYNTAX_NUMERIC: {
        const offset = sc.tokenOffset
        const length = sc.pos - offset
        let value = sc.readNumericValue()
        if (Number.isNaN(value)) {
          this.handleError(PARSE_ERROR_INVALID_NUMBER_FORMAT)
          value = 0
        }
        this.scanNext()
        return parent === undefined
          ? { type: 'number', offset, length, value }
          : { type: 'number', offset, length, parent, value }
      }
      case SYNTAX_NULL:
      case SYNTAX_TRUE:
      case SYNTAX_FALSE: {
        const offset = sc.tokenOffset
        const length = sc.pos - offset
        const value = sc.token === SYNTAX_NULL ? null : sc.token === SYNTAX_TRUE
        const type = getNodeType(value)
        this.scanNext()
        return parent === undefined
          ? { type, offset, length, value }
          : { type, offset, length, parent, value }
      }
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
        return null
    }
  }

  parseDocument(allowEmptyContent: boolean): Node | undefined {
    this.scanNext()
    if (this.scanner.token === SYNTAX_EOF) {
      if (!allowEmptyContent) {
        this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      }
      return undefined
    }
    const root = this.parseValue(undefined)
    if (root === null) {
      this.handleError(PARSE_ERROR_VALUE_EXPECTED)
      return undefined
    }
    if (this.scanner.getToken() !== SYNTAX_EOF) {
      this.handleError(PARSE_ERROR_END_OF_FILE_EXPECTED)
    }
    return root
  }
}

export function parseTree(
  text: string,
  errors: ParseError[] = [],
  options: ParseOptions = DEFAULT_OPTIONS
): Node | undefined {
  return new JsoncTreeParser(text, errors, options).parseDocument(
    Boolean(options?.allowEmptyContent)
  )
}

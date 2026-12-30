// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

export const SCAN_ERROR_NONE = 0
export const SCAN_ERROR_UNEXPECTED_END_OF_COMMENT = 1
export const SCAN_ERROR_UNEXPECTED_END_OF_STRING = 2
export const SCAN_ERROR_UNEXPECTED_END_OF_NUMBER = 3
export const SCAN_ERROR_INVALID_UNICODE = 4
export const SCAN_ERROR_INVALID_ESCAPE_CHARACTER = 5
export const SCAN_ERROR_INVALID_CHARACTER = 6

export type ScanErrorCode = 0 | 1 | 2 | 3 | 4 | 5 | 6

export const SYNTAX_OPEN_BRACE = 1
export const SYNTAX_CLOSE_BRACE = 2
export const SYNTAX_OPEN_BRACKET = 3
export const SYNTAX_CLOSE_BRACKET = 4
export const SYNTAX_COMMA = 5
export const SYNTAX_COLON = 6
export const SYNTAX_NULL = 7
export const SYNTAX_TRUE = 8
export const SYNTAX_FALSE = 9
export const SYNTAX_STRING = 10
export const SYNTAX_NUMERIC = 11
export const SYNTAX_LINE_COMMENT = 12
export const SYNTAX_BLOCK_COMMENT = 13
export const SYNTAX_LINE_BREAK = 14
export const SYNTAX_TRIVIA = 15
export const SYNTAX_UNKNOWN = 16
export const SYNTAX_EOF = 17

export type SyntaxKindCode =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17

export const PARSE_ERROR_INVALID_SYMBOL = 1
export const PARSE_ERROR_INVALID_NUMBER_FORMAT = 2
export const PARSE_ERROR_PROPERTY_NAME_EXPECTED = 3
export const PARSE_ERROR_VALUE_EXPECTED = 4
export const PARSE_ERROR_COLON_EXPECTED = 5
export const PARSE_ERROR_COMMA_EXPECTED = 6
export const PARSE_ERROR_CLOSE_BRACE_EXPECTED = 7
export const PARSE_ERROR_CLOSE_BRACKET_EXPECTED = 8
export const PARSE_ERROR_END_OF_FILE_EXPECTED = 9
export const PARSE_ERROR_INVALID_COMMENT_TOKEN = 10
export const PARSE_ERROR_UNEXPECTED_END_OF_COMMENT = 11
export const PARSE_ERROR_UNEXPECTED_END_OF_STRING = 12
export const PARSE_ERROR_UNEXPECTED_END_OF_NUMBER = 13
export const PARSE_ERROR_INVALID_UNICODE = 14
export const PARSE_ERROR_INVALID_ESCAPE_CHARACTER = 15
export const PARSE_ERROR_INVALID_CHARACTER = 16

export type ParseErrorCodeValue =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16

export type JSONScanner = {
  setPosition(pos: number): void
  scan(): SyntaxKindCode
  getPosition(): number
  getToken(): SyntaxKindCode
  getTokenValue(): string
  getTokenOffset(): number
  getTokenLength(): number
  getTokenStartLine(): number
  getTokenStartCharacter(): number
  getTokenError(): ScanErrorCode
}

export type ParseError = {
  error: number
  offset: number
  length: number
}

export type ParseOptions = {
  disallowComments?: boolean
  allowTrailingComma?: boolean
  allowEmptyContent?: boolean
}

export type NodeType = 'object' | 'array' | 'property' | 'string' | 'number' | 'boolean' | 'null'

export type Node = {
  readonly type: NodeType
  readonly value?: unknown
  readonly offset: number
  readonly length: number
  readonly colonOffset?: number
  readonly parent?: Node
  readonly children?: Node[]
}

export type MutableNode = {
  type: NodeType
  value?: unknown
  offset: number
  length: number
  colonOffset?: number
  parent?: MutableNode
  children?: MutableNode[]
}

export type Segment = string | number
export type JSONPath = Segment[]

export type JSONVisitor = {
  onObjectBegin?: (
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number,
    pathSupplier: () => JSONPath
  ) => boolean | void
  onObjectProperty?: (
    property: string,
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number,
    pathSupplier: () => JSONPath
  ) => void
  onObjectEnd?: (offset: number, length: number, startLine: number, startCharacter: number) => void
  onArrayBegin?: (
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number,
    pathSupplier: () => JSONPath
  ) => boolean | void
  onArrayEnd?: (offset: number, length: number, startLine: number, startCharacter: number) => void
  onLiteralValue?: (
    value: unknown,
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number,
    pathSupplier: () => JSONPath
  ) => void
  onSeparator?: (
    character: string,
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number
  ) => void
  onComment?: (offset: number, length: number, startLine: number, startCharacter: number) => void
  onError?: (
    error: ParseErrorCodeValue,
    offset: number,
    length: number,
    startLine: number,
    startCharacter: number
  ) => void
}

export type Edit = {
  offset: number
  length: number
  content: string
}

export type Range = {
  offset: number
  length: number
}

export type FormattingOptions = {
  tabSize?: number
  insertSpaces?: boolean
  eol?: string
  insertFinalNewline?: boolean
  keepLines?: boolean
}

export type ModificationOptions = {
  formattingOptions?: FormattingOptions
  isArrayInsertion?: boolean
  getInsertionIndex?: (properties: string[]) => number
}

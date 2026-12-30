export type JsonToken =
  | { readonly name: 'startObject' }
  | { readonly name: 'endObject' }
  | { readonly name: 'startArray' }
  | { readonly name: 'endArray' }
  | { readonly name: 'startKey' }
  | { readonly name: 'endKey' }
  | { readonly name: 'keyValue'; readonly value: string }
  | { readonly name: 'startString' }
  | { readonly name: 'endString' }
  | { readonly name: 'stringValue'; readonly value: string }
  | { readonly name: 'stringChunk'; readonly value: string }
  | { readonly name: 'startNumber' }
  | { readonly name: 'endNumber' }
  | { readonly name: 'numberValue'; readonly value: string }
  | { readonly name: 'numberChunk'; readonly value: string }
  | { readonly name: 'trueValue'; readonly value: true }
  | { readonly name: 'falseValue'; readonly value: false }
  | { readonly name: 'nullValue'; readonly value: null }

export type StreamingJsonParserOptions = {
  packValues?: boolean
  packKeys?: boolean
  packStrings?: boolean
  packNumbers?: boolean
  streamValues?: boolean
  streamKeys?: boolean
  streamStrings?: boolean
  streamNumbers?: boolean
  maxDepth?: number
  maxPackedLength?: number
  /** When returning false for a string/number value, validates RFC 8259 syntax without allocating its payload. */
  shouldRetainScalar?: () => boolean
}

export type StreamingJsonParser = {
  write: (chunk: string, onToken: (token: JsonToken) => void) => void
  end: (onToken: (token: JsonToken) => void) => void
}

export const DEFAULT_JSON_MAX_DEPTH = 1024
// Matches stream-json's bound below V8's string limit so oversized scalars fail deterministically.
export const DEFAULT_JSON_MAX_PACKED_LENGTH = 2 ** 28

export const STATE_VALUE = 0
export const STATE_VALUE1 = 1
export const STATE_KEY = 2
export const STATE_KEY1 = 3
export const STATE_COLON = 4
export const STATE_OBJECT_STOP = 5
export const STATE_ARRAY_STOP = 6
export const STATE_DONE = 7
export const STATE_STRING = 8
export const STATE_KEY_VAL = 9
export const STATE_NUM_START = 10
export const STATE_NUM_DIGIT = 11
export const STATE_NUM_FRAC_OR_EXP = 12
export const STATE_NUM_FRAC_START = 13
export const STATE_NUM_FRAC_DIGIT = 14
export const STATE_NUM_EXP_SIGN = 15
export const STATE_NUM_EXP_START = 16
export const STATE_NUM_EXP_DIGIT = 17

export const PARENT_NONE = 0
export const PARENT_OBJECT = 1
export const PARENT_ARRAY = 2

export const ASCII_TAB = 9
export const ASCII_LF = 10
export const ASCII_CR = 13
export const ASCII_SPACE = 32
export const ASCII_QUOTE = 34
export const ASCII_PLUS = 43
export const ASCII_COMMA = 44
export const ASCII_MINUS = 45
export const ASCII_DOT = 46
export const ASCII_SLASH = 47
export const ASCII_ZERO = 48
export const ASCII_ONE = 49
export const ASCII_NINE = 57
export const ASCII_COLON = 58
export const ASCII_UPPER_A = 65
export const ASCII_UPPER_E = 69
export const ASCII_UPPER_F = 70
export const ASCII_OPEN_BRACKET = 91
export const ASCII_BACKSLASH = 92
export const ASCII_CLOSE_BRACKET = 93
export const ASCII_LOWER_A = 97
export const ASCII_LOWER_B = 98
export const ASCII_LOWER_E = 101
export const ASCII_LOWER_F = 102
export const ASCII_LOWER_N = 110
export const ASCII_LOWER_R = 114
export const ASCII_LOWER_T = 116
export const ASCII_LOWER_U = 117
export const ASCII_OPEN_BRACE = 123
export const ASCII_CLOSE_BRACE = 125

export const HIGH_SURROGATE_FIRST = 0xd800
export const HIGH_SURROGATE_LAST = 0xdbff
export const UTF8_BOM = 0xfeff

export const TOKEN_START_OBJECT: JsonToken = { name: 'startObject' }
export const TOKEN_END_OBJECT: JsonToken = { name: 'endObject' }
export const TOKEN_START_ARRAY: JsonToken = { name: 'startArray' }
export const TOKEN_END_ARRAY: JsonToken = { name: 'endArray' }
export const TOKEN_START_STRING: JsonToken = { name: 'startString' }
export const TOKEN_END_STRING: JsonToken = { name: 'endString' }
export const TOKEN_START_NUMBER: JsonToken = { name: 'startNumber' }
export const TOKEN_END_NUMBER: JsonToken = { name: 'endNumber' }
export const TOKEN_START_KEY: JsonToken = { name: 'startKey' }
export const TOKEN_END_KEY: JsonToken = { name: 'endKey' }
export const TOKEN_TRUE: JsonToken = { name: 'trueValue', value: true }
export const TOKEN_FALSE: JsonToken = { name: 'falseValue', value: false }
export const TOKEN_NULL: JsonToken = { name: 'nullValue', value: null }
export const TOKEN_EMPTY_STRING: JsonToken = { name: 'stringValue', value: '' }
export const TOKEN_ZERO_NUMBER: JsonToken = { name: 'numberValue', value: '0' }

export type NumberScanOut = { end: number; phase: number }
export type StringScanOut = { nextIndex: number; closed: boolean; piece: string }
export type ResolvedParserFlags = {
  packKeys: boolean
  packStrings: boolean
  packNumbers: boolean
  streamKeys: boolean
  streamStrings: boolean
  streamNumbers: boolean
  maxDepth: number
  maxPackedLength: number
}

export function resolveParserFlags(options?: StreamingJsonParserOptions): ResolvedParserFlags {
  const packKeys = options?.packKeys ?? options?.packValues ?? true
  const packStrings = options?.packStrings ?? options?.packValues ?? true
  const packNumbers = options?.packNumbers ?? options?.packValues ?? true
  const streamKeys = !packKeys || (options?.streamKeys ?? options?.streamValues ?? true)
  const streamStrings = !packStrings || (options?.streamStrings ?? options?.streamValues ?? true)
  const streamNumbers = !packNumbers || (options?.streamNumbers ?? options?.streamValues ?? true)
  return {
    packKeys,
    packStrings,
    packNumbers,
    streamKeys,
    streamStrings,
    streamNumbers,
    maxDepth: options?.maxDepth ?? DEFAULT_JSON_MAX_DEPTH,
    maxPackedLength: options?.maxPackedLength ?? DEFAULT_JSON_MAX_PACKED_LENGTH
  }
}

/** Scans a JSON string body from `startIndex` until closing quote, chunk end, or incomplete escape. */
export function scanJsonStringSpan(
  buf: string,
  startIndex: number,
  retain: boolean,
  done: boolean,
  out: StringScanOut
): void {
  const len = buf.length
  let q = startIndex
  let rs = startIndex
  let decoded = ''

  while (q < len) {
    const cc = buf.charCodeAt(q)
    if (cc > ASCII_BACKSLASH || (cc > ASCII_QUOTE && cc < ASCII_BACKSLASH)) {
      q++
      continue
    }
    if (cc === ASCII_QUOTE) {
      out.nextIndex = q + 1
      out.closed = true
      out.piece = retain
        ? decoded.length === 0
          ? buf.slice(rs, q)
          : decoded + buf.slice(rs, q)
        : ''
      return
    }
    if (cc < ASCII_SPACE) {
      throw new Error('Parser cannot parse input: escaped characters')
    }
    if (cc === ASCII_BACKSLASH) {
      if (q + 1 >= len) {
        if (done) {
          throw new Error('Parser cannot parse input: escaped characters')
        }
        break
      }
      const esc = buf.charCodeAt(q + 1)
      if (esc === ASCII_LOWER_U) {
        if (q + 6 > len) {
          for (let k = q + 2; k < len; k++) {
            if (hexValue(buf.charCodeAt(k)) < 0) {
              throw new Error('Parser cannot parse input: escaped characters')
            }
          }
          if (done) {
            throw new Error('Parser cannot parse input: escaped characters')
          }
          break
        }
        const h0 = hexValue(buf.charCodeAt(q + 2))
        const h1 = hexValue(buf.charCodeAt(q + 3))
        const h2 = hexValue(buf.charCodeAt(q + 4))
        const h3 = hexValue(buf.charCodeAt(q + 5))
        if ((h0 | h1 | h2 | h3) < 0) {
          throw new Error('Parser cannot parse input: escaped characters')
        }
        if (retain) {
          if (q > rs) {
            decoded += buf.slice(rs, q)
          }
          decoded += String.fromCharCode((h0 << 12) | (h1 << 8) | (h2 << 4) | h3)
        }
        q += 6
        rs = q
        continue
      }
      const mapped = decodeSimpleEscape(esc)
      if (mapped === null) {
        throw new Error('Parser cannot parse input: escaped characters')
      }
      if (retain) {
        if (q > rs) {
          decoded += buf.slice(rs, q)
        }
        decoded += mapped
      }
      q += 2
      rs = q
      continue
    }
    q++
  }

  if (done) {
    throw new Error('Parser has expected a string value')
  }
  out.nextIndex = q
  out.closed = false
  out.piece = retain ? (decoded.length === 0 ? buf.slice(rs, q) : decoded + buf.slice(rs, q)) : ''
}

export function isWhitespace(cc: number): boolean {
  return cc === ASCII_SPACE || cc === ASCII_TAB || cc === ASCII_LF || cc === ASCII_CR
}

export function skipWhitespace(buf: string, index: number, len: number): number {
  let q = index
  while (q < len && isWhitespace(buf.charCodeAt(q))) {
    q++
  }
  return q
}

export function isNumberTerminator(cc: number): boolean {
  return (
    cc === ASCII_COMMA ||
    cc === ASCII_CLOSE_BRACE ||
    cc === ASCII_CLOSE_BRACKET ||
    cc === ASCII_SPACE ||
    cc === ASCII_TAB ||
    cc === ASCII_LF ||
    cc === ASCII_CR
  )
}

export function expectedAfterValue(parent: number): number {
  if (parent === PARENT_OBJECT) {
    return STATE_OBJECT_STOP
  }
  if (parent === PARENT_ARRAY) {
    return STATE_ARRAY_STOP
  }
  return STATE_DONE
}

export function assertPackedLength(length: number, maxPackedLength: number): void {
  if (length > maxPackedLength) {
    throw new RangeError(`parser: a packed value exceeds maxPackedLength (${maxPackedLength})`)
  }
}

export function unexpectedAfterNumberError(parent: number): Error {
  return new Error(
    parent === PARENT_NONE
      ? 'Parser cannot parse input: unexpected characters'
      : "Parser cannot parse input: expected ','"
  )
}

export function numberStartError(state: number): Error {
  if (state === STATE_NUM_START) {
    return new Error('Parser cannot parse input: expected a starting digit')
  }
  if (state === STATE_NUM_FRAC_START) {
    return new Error('Parser cannot parse input: expected a fractional part of a number')
  }
  return new Error('Parser cannot parse input: expected an exponent part of a number')
}

export function nextNumberStateAfterDigit(state: number, cc: number): number {
  if (state === STATE_NUM_START) {
    return cc === ASCII_ZERO ? STATE_NUM_FRAC_OR_EXP : STATE_NUM_DIGIT
  }
  return state === STATE_NUM_FRAC_START ? STATE_NUM_FRAC_DIGIT : STATE_NUM_EXP_DIGIT
}

export function hexValue(cc: number): number {
  if (cc >= ASCII_ZERO && cc <= ASCII_NINE) {
    return cc - ASCII_ZERO
  }
  if (cc >= ASCII_LOWER_A && cc <= ASCII_LOWER_F) {
    return cc - ASCII_LOWER_A + 10
  }
  if (cc >= ASCII_UPPER_A && cc <= ASCII_UPPER_F) {
    return cc - ASCII_UPPER_A + 10
  }
  return -1
}

export function decodeSimpleEscape(cc: number): string | null {
  switch (cc) {
    case ASCII_QUOTE:
      return '"'
    case ASCII_BACKSLASH:
      return '\\'
    case ASCII_SLASH:
      return '/'
    case ASCII_LOWER_B:
      return '\b'
    case ASCII_LOWER_F:
      return '\f'
    case ASCII_LOWER_N:
      return '\n'
    case ASCII_LOWER_R:
      return '\r'
    case ASCII_LOWER_T:
      return '\t'
    default:
      return null
  }
}

export function scanAsciiDigits(buf: string, start: number, len: number): number {
  let q = start
  while (q < len) {
    const cc = buf.charCodeAt(q)
    if (cc >= ASCII_ZERO && cc <= ASCII_NINE) {
      q++
    } else {
      break
    }
  }
  return q
}

/** Scans an RFC 8259 JSON number prefix starting at `index`, writing end offset and final phase into `out`. */
export function scanJsonNumberPrefix(
  buf: string,
  index: number,
  len: number,
  cc: number,
  out: NumberScanOut
): void {
  let q = index
  let phase = STATE_NUM_DIGIT
  if (cc === ASCII_MINUS) {
    q++
    phase = STATE_NUM_START
    if (q < len) {
      const d = buf.charCodeAt(q)
      if (d === ASCII_ZERO) {
        q++
        phase = STATE_NUM_FRAC_OR_EXP
      } else if (d >= ASCII_ONE && d <= ASCII_NINE) {
        q = scanAsciiDigits(buf, q + 1, len)
        phase = STATE_NUM_DIGIT
      } else {
        throw new Error('Parser cannot parse input: expected a starting digit')
      }
    }
  } else if (cc === ASCII_ZERO) {
    q++
    phase = STATE_NUM_FRAC_OR_EXP
  } else {
    q = scanAsciiDigits(buf, q + 1, len)
    phase = STATE_NUM_DIGIT
  }

  if (q < len && buf.charCodeAt(q) === ASCII_DOT) {
    q++
    phase = STATE_NUM_FRAC_START
    if (q < len) {
      const fd = buf.charCodeAt(q)
      if (fd < ASCII_ZERO || fd > ASCII_NINE) {
        throw new Error('Parser cannot parse input: expected a fractional part of a number')
      }
      q = scanAsciiDigits(buf, q + 1, len)
      phase = STATE_NUM_FRAC_DIGIT
    }
  }

  if (q < len && (buf.charCodeAt(q) === ASCII_LOWER_E || buf.charCodeAt(q) === ASCII_UPPER_E)) {
    q++
    phase = STATE_NUM_EXP_SIGN
    if (q < len) {
      const sc = buf.charCodeAt(q)
      if (sc === ASCII_PLUS || sc === ASCII_MINUS) {
        q++
        phase = STATE_NUM_EXP_START
      }
    }
    if (q < len) {
      const ed = buf.charCodeAt(q)
      if (ed < ASCII_ZERO || ed > ASCII_NINE) {
        throw new Error('Parser cannot parse input: expected an exponent part of a number')
      }
      q = scanAsciiDigits(buf, q + 1, len)
      phase = STATE_NUM_EXP_DIGIT
    }
  }

  out.end = q
  out.phase = phase
}

/** Returns 1 if matched, 0 if more input is needed, or throws on invalid literal syntax. */
export function matchJsonLiteral(
  buf: string,
  index: number,
  len: number,
  literal: string,
  done: boolean
): number {
  const litLen = literal.length
  const avail = Math.min(litLen, len - index)
  for (let i = 1; i < avail; i++) {
    if (buf.charCodeAt(index + i) !== literal.charCodeAt(i)) {
      throw new Error('Parser cannot parse input: expected a value')
    }
  }
  if (index + litLen > len) {
    if (done) {
      throw new Error('Parser cannot parse input: expected a value')
    }
    return 0
  }
  if (index + litLen === len && !done) {
    return 0
  }
  if (index + litLen < len && !isNumberTerminator(buf.charCodeAt(index + litLen))) {
    throw new Error('Parser cannot parse input: expected a value')
  }
  return 1
}

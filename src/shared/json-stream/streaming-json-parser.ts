import * as J from './streaming-json-tokens'
import type {
  JsonToken,
  StreamingJsonParser,
  StreamingJsonParserOptions
} from './streaming-json-tokens'

export type { JsonToken, StreamingJsonParser, StreamingJsonParserOptions }

/** RFC 8259-strict incremental streaming JSON tokenizer with zero-allocation discarded scalar mode. */
export function createStreamingJsonParser(
  options?: StreamingJsonParserOptions
): StreamingJsonParser {
  const flags = J.resolveParserFlags(options)
  const shouldRetainScalar = options?.shouldRetainScalar

  let atStart = true
  let done = false
  let state = J.STATE_VALUE
  let parent = J.PARENT_NONE
  let openNumber = false
  let retainCurrentScalar = true
  let accumulator = ''
  let heldSurrogate = ''
  let buffer = ''
  const stack: number[] = []
  const numberScan: J.NumberScanOut = { end: 0, phase: J.STATE_NUM_DIGIT }
  const stringScan: J.StringScanOut = { nextIndex: 0, closed: false, piece: '' }

  const emitStreamChunk = (value: string, onToken: (token: JsonToken) => void): void => {
    let chunk = heldSurrogate.length > 0 ? heldSurrogate + value : value
    heldSurrogate = ''
    const last = chunk.charCodeAt(chunk.length - 1)
    if (last >= J.HIGH_SURROGATE_FIRST && last <= J.HIGH_SURROGATE_LAST) {
      heldSurrogate = chunk.slice(-1)
      if (chunk.length === 1) {
        return
      }
      chunk = chunk.slice(0, -1)
    }
    onToken({ name: 'stringChunk', value: chunk })
  }

  const emitCompleteNumber = (
    buf: string,
    start: number,
    end: number,
    onToken: (token: JsonToken) => void
  ): void => {
    const numText =
      retainCurrentScalar && (flags.streamNumbers || flags.packNumbers) ? buf.slice(start, end) : ''
    if (flags.streamNumbers) {
      onToken(J.TOKEN_START_NUMBER)
      if (retainCurrentScalar) {
        onToken({ name: 'numberChunk', value: numText })
      }
      onToken(J.TOKEN_END_NUMBER)
    }
    if (flags.packNumbers) {
      if (retainCurrentScalar) {
        J.assertPackedLength(numText.length, flags.maxPackedLength)
        onToken({ name: 'numberValue', value: numText })
      } else {
        onToken(J.TOKEN_ZERO_NUMBER)
      }
    }
    retainCurrentScalar = true
  }

  const finishOpenNumber = (onToken: (token: JsonToken) => void): void => {
    openNumber = false
    if (flags.streamNumbers) {
      onToken(J.TOKEN_END_NUMBER)
    }
    const value = accumulator
    accumulator = ''
    if (flags.packNumbers) {
      if (retainCurrentScalar) {
        J.assertPackedLength(value.length, flags.maxPackedLength)
        onToken({ name: 'numberValue', value })
      } else {
        onToken(J.TOKEN_ZERO_NUMBER)
      }
    }
    retainCurrentScalar = true
  }

  const emitNumberSpan = (
    buf: string,
    start: number,
    end: number,
    onToken: (token: JsonToken) => void
  ): void => {
    if (!retainCurrentScalar || (!flags.streamNumbers && !flags.packNumbers)) {
      return
    }
    const span = buf.slice(start, end)
    if (flags.streamNumbers) {
      onToken({ name: 'numberChunk', value: span })
    }
    if (flags.packNumbers) {
      accumulator += span
      J.assertPackedLength(accumulator.length, flags.maxPackedLength)
    }
  }

  const consumeStringBody = (
    buf: string,
    startIndex: number,
    isKey: boolean,
    onToken: (token: JsonToken) => void
  ): number => {
    const retain = isKey || retainCurrentScalar
    const stream = isKey ? flags.streamKeys : flags.streamStrings
    const pack = isKey ? flags.packKeys : flags.packStrings
    J.scanJsonStringSpan(buf, startIndex, retain, done, stringScan)
    const piece = stringScan.piece
    stringScan.piece = ''

    if (stringScan.closed) {
      if (retain) {
        if (stream) {
          if (piece.length > 0) {
            emitStreamChunk(piece, onToken)
          }
          if (heldSurrogate.length > 0) {
            onToken({ name: 'stringChunk', value: heldSurrogate })
            heldSurrogate = ''
          }
          onToken(isKey ? J.TOKEN_END_KEY : J.TOKEN_END_STRING)
        }
        if (pack) {
          const full = accumulator.length === 0 ? piece : accumulator + piece
          accumulator = ''
          J.assertPackedLength(full.length, flags.maxPackedLength)
          onToken(isKey ? { name: 'keyValue', value: full } : { name: 'stringValue', value: full })
        }
      } else {
        if (stream) {
          onToken(J.TOKEN_END_STRING)
        }
        if (pack) {
          onToken(J.TOKEN_EMPTY_STRING)
        }
      }
      retainCurrentScalar = true
      state = isKey ? J.STATE_COLON : J.expectedAfterValue(parent)
      return stringScan.nextIndex
    }

    if (retain && piece.length > 0) {
      if (stream) {
        emitStreamChunk(piece, onToken)
      }
      if (pack) {
        accumulator += piece
        J.assertPackedLength(accumulator.length, flags.maxPackedLength)
      }
    }
    return stringScan.nextIndex
  }

  /** Advances incremental cross-chunk number states; returns `-1` when more input is required. */
  const stepIncrementalNumber = (
    buf: string,
    index: number,
    len: number,
    onToken: (token: JsonToken) => void
  ): number => {
    switch (state) {
      case J.STATE_NUM_START:
      case J.STATE_NUM_FRAC_START:
      case J.STATE_NUM_EXP_START: {
        if (index >= len) {
          if (done) {
            throw J.numberStartError(state)
          }
          return -1
        }
        const cc = buf.charCodeAt(index)
        if (cc < J.ASCII_ZERO || cc > J.ASCII_NINE) {
          throw J.numberStartError(state)
        }
        emitNumberSpan(buf, index, index + 1, onToken)
        state = J.nextNumberStateAfterDigit(state, cc)
        return index + 1
      }

      case J.STATE_NUM_DIGIT:
      case J.STATE_NUM_FRAC_DIGIT:
      case J.STATE_NUM_EXP_DIGIT: {
        const end = J.scanAsciiDigits(buf, index, len)
        if (end > index) {
          emitNumberSpan(buf, index, end, onToken)
          index = end
        }
        if (index < len) {
          if (state === J.STATE_NUM_DIGIT) {
            state = J.STATE_NUM_FRAC_OR_EXP
            return index
          }
          const cc = buf.charCodeAt(index)
          if (
            state === J.STATE_NUM_FRAC_DIGIT &&
            (cc === J.ASCII_LOWER_E || cc === J.ASCII_UPPER_E)
          ) {
            emitNumberSpan(buf, index, index + 1, onToken)
            state = J.STATE_NUM_EXP_SIGN
            return index + 1
          }
          if (!J.isNumberTerminator(cc)) {
            throw J.unexpectedAfterNumberError(parent)
          }
          state = J.expectedAfterValue(parent)
          return index
        }
        if (done) {
          state = J.expectedAfterValue(parent)
          return index
        }
        return -1
      }

      case J.STATE_NUM_FRAC_OR_EXP: {
        if (index >= len) {
          if (done) {
            state = J.expectedAfterValue(parent)
            return index
          }
          return -1
        }
        const cc = buf.charCodeAt(index)
        if (cc === J.ASCII_DOT) {
          emitNumberSpan(buf, index, index + 1, onToken)
          state = J.STATE_NUM_FRAC_START
          return index + 1
        }
        if (cc === J.ASCII_LOWER_E || cc === J.ASCII_UPPER_E) {
          emitNumberSpan(buf, index, index + 1, onToken)
          state = J.STATE_NUM_EXP_SIGN
          return index + 1
        }
        if (!J.isNumberTerminator(cc)) {
          throw J.unexpectedAfterNumberError(parent)
        }
        state = J.expectedAfterValue(parent)
        return index
      }

      case J.STATE_NUM_EXP_SIGN: {
        if (index >= len) {
          if (done) {
            throw new Error('Parser has expected an exponent value of a number')
          }
          return -1
        }
        const cc = buf.charCodeAt(index)
        if (cc === J.ASCII_PLUS || cc === J.ASCII_MINUS) {
          emitNumberSpan(buf, index, index + 1, onToken)
          index++
        }
        state = J.STATE_NUM_EXP_START
        return index
      }

      default:
        return -1
    }
  }

  const consumeValueNumber = (
    buf: string,
    index: number,
    len: number,
    cc: number,
    onToken: (token: JsonToken) => void
  ): number => {
    retainCurrentScalar = shouldRetainScalar ? shouldRetainScalar() : true
    J.scanJsonNumberPrefix(buf, index, len, cc, numberScan)
    const q = numberScan.end
    if (q < len) {
      if (!J.isNumberTerminator(buf.charCodeAt(q))) {
        throw J.unexpectedAfterNumberError(parent)
      }
      emitCompleteNumber(buf, index, q, onToken)
      state = J.expectedAfterValue(parent)
      return q
    }
    openNumber = true
    if (flags.streamNumbers) {
      onToken(J.TOKEN_START_NUMBER)
    }
    emitNumberSpan(buf, index, q, onToken)
    state = numberScan.phase
    return q
  }

  const processBuffer = (onToken: (token: JsonToken) => void): void => {
    const buf = buffer
    const len = buf.length
    let index = 0

    main: for (;;) {
      switch (state) {
        case J.STATE_VALUE1:
        case J.STATE_VALUE: {
          index = J.skipWhitespace(buf, index, len)
          if (index >= len) {
            if (done) {
              throw new Error('Parser has expected a value')
            }
            break main
          }
          const cc = buf.charCodeAt(index)
          if (cc === J.ASCII_QUOTE) {
            retainCurrentScalar = shouldRetainScalar ? shouldRetainScalar() : true
            if (flags.streamStrings) {
              onToken(J.TOKEN_START_STRING)
            }
            state = J.STATE_STRING
            index = consumeStringBody(buf, index + 1, false, onToken)
            if (state === J.STATE_STRING) {
              break main
            }
            continue main
          }
          if (cc === J.ASCII_OPEN_BRACE || cc === J.ASCII_OPEN_BRACKET) {
            if (stack.length >= flags.maxDepth) {
              throw new RangeError(
                `parser: JSON nesting depth exceeds maxDepth (${flags.maxDepth})`
              )
            }
            const isObject = cc === J.ASCII_OPEN_BRACE
            onToken(isObject ? J.TOKEN_START_OBJECT : J.TOKEN_START_ARRAY)
            stack.push(parent)
            parent = isObject ? J.PARENT_OBJECT : J.PARENT_ARRAY
            state = isObject ? J.STATE_KEY1 : J.STATE_VALUE1
            index++
            continue main
          }
          if (cc === J.ASCII_CLOSE_BRACKET) {
            if (state !== J.STATE_VALUE1) {
              throw new Error("Parser cannot parse input: unexpected token ']'")
            }
            onToken(J.TOKEN_END_ARRAY)
            parent = stack.pop() ?? J.PARENT_NONE
            state = J.expectedAfterValue(parent)
            index++
            continue main
          }
          if (cc === J.ASCII_MINUS || (cc >= J.ASCII_ZERO && cc <= J.ASCII_NINE)) {
            index = consumeValueNumber(buf, index, len, cc, onToken)
            if (openNumber) {
              break main
            }
            continue main
          }
          if (cc === J.ASCII_LOWER_T || cc === J.ASCII_LOWER_F || cc === J.ASCII_LOWER_N) {
            const literal =
              cc === J.ASCII_LOWER_T ? 'true' : cc === J.ASCII_LOWER_F ? 'false' : 'null'
            if (J.matchJsonLiteral(buf, index, len, literal, done) === 0) {
              break main
            }
            onToken(
              cc === J.ASCII_LOWER_T
                ? J.TOKEN_TRUE
                : cc === J.ASCII_LOWER_F
                  ? J.TOKEN_FALSE
                  : J.TOKEN_NULL
            )
            index += literal.length
            state = J.expectedAfterValue(parent)
            continue main
          }
          throw new Error('Parser cannot parse input: expected a value')
        }

        case J.STATE_STRING:
        case J.STATE_KEY_VAL: {
          const prev = state
          index = consumeStringBody(buf, index, prev === J.STATE_KEY_VAL, onToken)
          if (state === prev) {
            break main
          }
          continue main
        }

        case J.STATE_KEY1:
        case J.STATE_KEY: {
          index = J.skipWhitespace(buf, index, len)
          if (index >= len) {
            if (done) {
              throw new Error('Parser cannot parse input: expected an object key')
            }
            break main
          }
          const cc = buf.charCodeAt(index)
          if (cc === J.ASCII_QUOTE) {
            if (flags.streamKeys) {
              onToken(J.TOKEN_START_KEY)
            }
            state = J.STATE_KEY_VAL
            index = consumeStringBody(buf, index + 1, true, onToken)
            if (state === J.STATE_KEY_VAL) {
              break main
            }
            continue main
          }
          if (cc === J.ASCII_CLOSE_BRACE) {
            if (state !== J.STATE_KEY1) {
              throw new Error("Parser cannot parse input: unexpected token '}'")
            }
            onToken(J.TOKEN_END_OBJECT)
            parent = stack.pop() ?? J.PARENT_NONE
            state = J.expectedAfterValue(parent)
            index++
            continue main
          }
          throw new Error('Parser cannot parse input: expected an object key')
        }

        case J.STATE_COLON: {
          index = J.skipWhitespace(buf, index, len)
          if (index >= len) {
            if (done) {
              throw new Error("Parser cannot parse input: expected ':'")
            }
            break main
          }
          if (buf.charCodeAt(index) === J.ASCII_COLON) {
            state = J.STATE_VALUE
            index++
            continue main
          }
          throw new Error("Parser cannot parse input: expected ':'")
        }

        case J.STATE_ARRAY_STOP:
        case J.STATE_OBJECT_STOP: {
          index = J.skipWhitespace(buf, index, len)
          if (index >= len) {
            if (done) {
              throw new Error("Parser cannot parse input: expected ','")
            }
            break main
          }
          if (openNumber) {
            finishOpenNumber(onToken)
          }
          const cc = buf.charCodeAt(index)
          if (cc === J.ASCII_COMMA) {
            state = state === J.STATE_ARRAY_STOP ? J.STATE_VALUE : J.STATE_KEY
            index++
            continue main
          }
          if (cc === J.ASCII_CLOSE_BRACE || cc === J.ASCII_CLOSE_BRACKET) {
            if (
              cc === J.ASCII_CLOSE_BRACE
                ? state === J.STATE_ARRAY_STOP
                : state !== J.STATE_ARRAY_STOP
            ) {
              throw new Error(
                `Parser cannot parse input: expected '${state === J.STATE_ARRAY_STOP ? ']' : '}'}'`
              )
            }
            onToken(cc === J.ASCII_CLOSE_BRACE ? J.TOKEN_END_OBJECT : J.TOKEN_END_ARRAY)
            parent = stack.pop() ?? J.PARENT_NONE
            state = J.expectedAfterValue(parent)
            index++
            continue main
          }
          throw new Error("Parser cannot parse input: expected ','")
        }

        case J.STATE_DONE: {
          const next = J.skipWhitespace(buf, index, len)
          if (next > index && openNumber) {
            finishOpenNumber(onToken)
          }
          index = next
          if (index >= len) {
            break main
          }
          throw new Error('Parser cannot parse input: unexpected characters')
        }

        default: {
          const next = stepIncrementalNumber(buf, index, len, onToken)
          if (next < 0) {
            index = len
            break main
          }
          index = next
          continue main
        }
      }
    }

    if (done && openNumber) {
      finishOpenNumber(onToken)
    }
    buffer = index >= len ? '' : buf.slice(index)
  }

  return {
    write(chunk, onToken) {
      if (chunk.length === 0) {
        return
      }
      let text = chunk
      if (atStart) {
        atStart = false
        if (text.charCodeAt(0) === J.UTF8_BOM) {
          text = text.slice(1)
          if (text.length === 0) {
            return
          }
        }
      }
      buffer = buffer.length === 0 ? text : buffer + text
      processBuffer(onToken)
    },
    end(onToken) {
      done = true
      processBuffer(onToken)
    }
  }
}

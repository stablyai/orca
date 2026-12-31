import {
  isNumberDelimiter,
  readJsonString,
  skipJsonLiteral,
  skipWhitespaceAt
} from './json-rpc-record-prefix'

/** Bit positions for routing keys inspected by the agent-line envelope gate. */
export const ROUTING_KEY_ID = 1
const ROUTING_KEY_METHOD = 2
const ROUTING_KEY_TYPE = 4
const ROUTING_KEY_REQUEST_ID = 8
export const ROUTING_KEY_RESULT = 16
export const ROUTING_KEY_ERROR = 32

function scanJsonStringEnd(value: string, start: number): number {
  if (value.charCodeAt(start) !== 0x22) {
    return -1
  }
  let escaped = false
  let needsParse = false
  const len = value.length
  for (let index = start + 1; index < len; index += 1) {
    const code = value.charCodeAt(index)
    if (escaped) {
      escaped = false
    } else if (code === 0x5c) {
      escaped = true
      needsParse = true
    } else if (code === 0x22) {
      if (!needsParse) {
        return index + 1
      }
      try {
        const parsed: unknown = JSON.parse(value.slice(start, index + 1))
        return typeof parsed === 'string' ? index + 1 : -1
      } catch {
        return -1
      }
    } else if (code < 0x20) {
      return -1
    }
  }
  return -1
}

const JSON_NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/

function scanJsonNumberEnd(prefix: string, cursor: number, ch: number): number {
  const len = prefix.length
  if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
    const digitsStart = ch === 0x2d ? cursor + 1 : cursor
    let numEnd = digitsStart
    if (numEnd < len) {
      const firstDigit = prefix.charCodeAt(numEnd)
      if (firstDigit === 0x30) {
        numEnd += 1
      } else if (firstDigit >= 0x31 && firstDigit <= 0x39) {
        numEnd += 1
        while (numEnd < len) {
          const d = prefix.charCodeAt(numEnd)
          if (d < 0x30 || d > 0x39) {
            break
          }
          numEnd += 1
        }
      }
      const nextCode = numEnd < len ? prefix.charCodeAt(numEnd) : 0
      if (
        numEnd > digitsStart &&
        nextCode !== 0x2e &&
        nextCode !== 0x65 &&
        nextCode !== 0x45 &&
        isNumberDelimiter(prefix, numEnd)
      ) {
        return numEnd
      }
    }
  }
  const rest = prefix.slice(cursor)
  const match = JSON_NUMBER_PATTERN.exec(rest)
  const numberEnd = cursor + (match?.[0].length ?? 0)
  return match && isNumberDelimiter(prefix, numberEnd) ? numberEnd : -1
}

function matchUnescapedRoutingKey(prefix: string, start: number, end: number): number {
  const keyLen = end - start
  if (keyLen === 2) {
    return prefix.charCodeAt(start) === 0x69 && prefix.charCodeAt(start + 1) === 0x64
      ? ROUTING_KEY_ID
      : 0
  }
  if (keyLen === 4) {
    return prefix.startsWith('type', start) ? ROUTING_KEY_TYPE : 0
  }
  if (keyLen === 5) {
    return prefix.startsWith('error', start) ? ROUTING_KEY_ERROR : 0
  }
  if (keyLen === 6) {
    if (prefix.startsWith('method', start)) {
      return ROUTING_KEY_METHOD
    }
    return prefix.startsWith('result', start) ? ROUTING_KEY_RESULT : 0
  }
  if (keyLen === 10) {
    return prefix.startsWith('request_id', start) ? ROUTING_KEY_REQUEST_ID : 0
  }
  return 0
}

function matchRoutingKeyName(name: string): number {
  switch (name) {
    case 'id':
      return ROUTING_KEY_ID
    case 'method':
      return ROUTING_KEY_METHOD
    case 'type':
      return ROUTING_KEY_TYPE
    case 'request_id':
      return ROUTING_KEY_REQUEST_ID
    case 'result':
      return ROUTING_KEY_RESULT
    case 'error':
      return ROUTING_KEY_ERROR
    default:
      return 0
  }
}

function parseEscapedRoutingKey(prefix: string, start: number, closeQuote: number): number {
  try {
    const parsed: unknown = JSON.parse(prefix.slice(start, closeQuote + 1))
    return typeof parsed === 'string' ? matchRoutingKeyName(parsed) : -1
  } catch {
    return -1
  }
}

type RoutingEnvelopeScan = {
  /** True only when the leading envelope reached `}` or a container value with no duplicate routing keys. */
  complete: boolean
  seenMask: number
  method: string | undefined
  type: string | undefined
}

/**
 * Single-pass routing-key envelope scan equivalent to `leadingJsonEnvelope(prefix, { stopAtContainer: true, maxFields })`
 * plus routing-key duplicate rejection, avoiding intermediate property arrays, non-routing slices, and duplicate-key Sets.
 */
export function scanLeadingJsonRoutingEnvelope(
  prefix: string,
  maxFields: number
): RoutingEnvelopeScan {
  const len = prefix.length
  let cursor = skipWhitespaceAt(prefix, 0)
  if (cursor >= len || prefix.charCodeAt(cursor) !== 0x7b) {
    return { complete: false, seenMask: 0, method: undefined, type: undefined }
  }
  cursor += 1
  let seenMask = 0
  let method: string | undefined
  let type: string | undefined
  let fields = 0
  while (fields < maxFields) {
    cursor = skipWhitespaceAt(prefix, cursor)
    if (cursor >= len || prefix.charCodeAt(cursor) !== 0x22) {
      break
    }
    let keyClose = -1
    let escaped = false
    let needsParse = false
    for (let index = cursor + 1; index < len; index += 1) {
      const code = prefix.charCodeAt(index)
      if (escaped) {
        escaped = false
      } else if (code === 0x5c) {
        escaped = true
        needsParse = true
      } else if (code === 0x22) {
        keyClose = index
        break
      } else if (code < 0x20) {
        break
      }
    }
    if (keyClose === -1) {
      break
    }
    const keyBit = needsParse
      ? parseEscapedRoutingKey(prefix, cursor, keyClose)
      : matchUnescapedRoutingKey(prefix, cursor + 1, keyClose)
    if (keyBit === -1) {
      break
    }
    cursor = skipWhitespaceAt(prefix, keyClose + 1)
    if (cursor >= len || prefix.charCodeAt(cursor) !== 0x3a) {
      break
    }
    cursor = skipWhitespaceAt(prefix, cursor + 1)
    const ch = cursor < len ? prefix.charCodeAt(cursor) : 0
    if (ch === 0x7b || ch === 0x5b) {
      if (keyBit !== 0) {
        if ((seenMask & keyBit) !== 0) {
          return { complete: false, seenMask, method, type }
        }
        seenMask |= keyBit
      }
      return { complete: true, seenMask, method, type }
    }
    let afterValue: number
    if (ch === 0x22) {
      if (keyBit === ROUTING_KEY_METHOD || keyBit === ROUTING_KEY_TYPE) {
        const parsedValue = readJsonString(prefix, cursor)
        if (parsedValue === null) {
          break
        }
        if (keyBit === ROUTING_KEY_METHOD) {
          method = parsedValue.text
        } else {
          type = parsedValue.text
        }
        afterValue = parsedValue.end
      } else {
        afterValue = scanJsonStringEnd(prefix, cursor)
        if (afterValue === -1) {
          break
        }
      }
    } else {
      const literalEnd = skipJsonLiteral(prefix, cursor)
      afterValue = literalEnd !== null ? literalEnd : scanJsonNumberEnd(prefix, cursor, ch)
      if (afterValue === -1) {
        break
      }
    }
    fields += 1
    if (keyBit !== 0) {
      if ((seenMask & keyBit) !== 0) {
        return { complete: false, seenMask, method, type }
      }
      seenMask |= keyBit
    }
    cursor = skipWhitespaceAt(prefix, afterValue)
    const sep = cursor < len ? prefix.charCodeAt(cursor) : 0
    cursor += 1
    if (sep === 0x7d) {
      return { complete: true, seenMask, method, type }
    }
    if (sep !== 0x2c) {
      break
    }
  }
  return { complete: false, seenMask, method, type }
}

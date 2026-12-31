export type JsonRpcPrefix =
  | { kind: 'response'; id: number }
  | { kind: 'server-request'; id: number | string; method: string }
  | { kind: 'notification'; method: string }
  | { kind: 'response-unknown' }
  | { kind: 'unknown' }

export type LeadingProperty = {
  key: string
  value?: string | number
  /** A number cut off by the prefix or malformed, unlike a valueless literal or container. */
  unreadableNumber?: true
}

function isJsonWhitespace(code: number): boolean {
  // Match /\s/ for JSON whitespace plus Unicode whitespace if ever present.
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

export function skipWhitespaceAt(prefix: string, cursor: number): number {
  const len = prefix.length
  while (cursor < len) {
    const code = prefix.charCodeAt(cursor)
    if (isJsonWhitespace(code)) {
      cursor += 1
    } else if (code > 0x7f && /\s/.test(prefix[cursor])) {
      cursor += 1
    } else {
      break
    }
  }
  return cursor
}

export function readJsonString(value: string, start: number): { end: number; text: string } | null {
  if (value.charCodeAt(start) !== 0x22) {
    return null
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
        return { end: index + 1, text: value.slice(start + 1, index) }
      }
      try {
        const parsed: unknown = JSON.parse(value.slice(start, index + 1))
        return typeof parsed === 'string' ? { end: index + 1, text: parsed } : null
      } catch {
        return null
      }
    } else if (code < 0x20) {
      // Unescaped control characters are invalid JSON strings; match JSON.parse rejection.
      return null
    }
  }
  return null
}

function skipJsonContainer(value: string, start: number): number | null {
  const opening = value.charCodeAt(start)
  const closing = opening === 0x7b ? 0x7d : opening === 0x5b ? 0x5d : 0
  if (closing === 0) {
    return null
  }
  const stack = [closing]
  let escaped = false
  let inString = false
  const len = value.length
  for (let index = start + 1; index < len; index += 1) {
    const code = value.charCodeAt(index)
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (code === 0x5c) {
        escaped = true
      } else if (code === 0x22) {
        inString = false
      }
      continue
    }
    if (code === 0x22) {
      inString = true
      continue
    }
    if (code === 0x7b) {
      stack.push(0x7d)
    } else if (code === 0x5b) {
      stack.push(0x5d)
    } else if (code === stack.at(-1)) {
      stack.pop()
      if (stack.length === 0) {
        return index + 1
      }
    }
  }
  return null
}

export function skipJsonLiteral(value: string, start: number): number | null {
  const first = value.charCodeAt(start)
  if (first === 0x74 && value.startsWith('true', start)) {
    return start + 4
  }
  if (first === 0x66 && value.startsWith('false', start)) {
    return start + 5
  }
  if (first === 0x6e && value.startsWith('null', start)) {
    return start + 4
  }
  return null
}

export function isNumberDelimiter(prefix: string, index: number): boolean {
  if (index >= prefix.length) {
    return false
  }
  const code = prefix.charCodeAt(index)
  return (
    code === 0x2c ||
    code === 0x7d ||
    isJsonWhitespace(code) ||
    (code > 0x7f && /\s/.test(prefix[index]))
  )
}

type ParsedJsonNumber = { readonly end: number; readonly value: number }
// Shared object sentinel avoids mixing strings with `{ end, value }` objects in Bun AOT.
const UNREADABLE_JSON_NUMBER: ParsedJsonNumber = { end: -1, value: Number.NaN }

function readJsonNumber(prefix: string, cursor: number, ch: number): ParsedJsonNumber | null {
  const len = prefix.length
  // Fast path for non-fractional JSON integers (nearly all JSON-RPC ids), avoiding slice + RegExp.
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
        return { end: numEnd, value: Number(prefix.slice(cursor, numEnd)) }
      }
    }
  }
  // The whole JSON number, ended by a delimiter, so `1e3` or a `12` cut from `123` is never read
  // as another id.
  const rest = prefix.slice(cursor)
  const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)
  const numberEnd = cursor + (match?.[0].length ?? 0)
  if (!match || !isNumberDelimiter(prefix, numberEnd)) {
    return match || /^-?$/.test(rest) ? UNREADABLE_JSON_NUMBER : null
  }
  return { end: numberEnd, value: Number(match[0]) }
}

/**
 * The leading top-level fields of a JSON object, read without parsing it. With `stopAtContainer`,
 * the scan ends at the first object or array value (its key is still listed), so an envelope's
 * `params`/`result` payload is never walked.
 */
type LeadingScanOptions = { stopAtContainer?: boolean; maxFields?: number }

export function leadingJsonProperties(
  prefix: string,
  options: LeadingScanOptions = {}
): LeadingProperty[] {
  return leadingJsonEnvelope(prefix, options).properties
}

/** Complete at a closing brace or `containerKey`, never at a prefix or field limit. */
export function leadingJsonEnvelope(
  prefix: string,
  options: LeadingScanOptions = {}
): { properties: LeadingProperty[]; complete: boolean; containerKey?: string } {
  const properties: LeadingProperty[] = []
  let complete = false
  const len = prefix.length
  let cursor = skipWhitespaceAt(prefix, 0)
  if (cursor >= len || prefix.charCodeAt(cursor) !== 0x7b) {
    return { properties, complete, containerKey: undefined }
  }
  cursor += 1
  const maxFields = options.maxFields ?? 8
  const stopAtContainer = options.stopAtContainer === true
  const stepSeparator = (afterValue: number): boolean => {
    cursor = skipWhitespaceAt(prefix, afterValue)
    const sep = cursor < len ? prefix.charCodeAt(cursor) : 0
    complete = sep === 0x7d
    cursor += 1
    return sep === 0x2c
  }
  while (properties.length < maxFields) {
    cursor = skipWhitespaceAt(prefix, cursor)
    const parsedKey = readJsonString(prefix, cursor)
    if (parsedKey === null) {
      break
    }
    const key = parsedKey.text
    cursor = skipWhitespaceAt(prefix, parsedKey.end)
    if (cursor >= len || prefix.charCodeAt(cursor) !== 0x3a) {
      break
    }
    cursor = skipWhitespaceAt(prefix, cursor + 1)
    const ch = cursor < len ? prefix.charCodeAt(cursor) : 0
    if (ch === 0x7b || ch === 0x5b) {
      properties.push({ key, value: undefined, unreadableNumber: undefined })
      if (stopAtContainer) {
        return { properties, complete: true, containerKey: key }
      }
      const valueEnd = skipJsonContainer(prefix, cursor)
      if (valueEnd === null || !stepSeparator(valueEnd)) {
        break
      }
      continue
    }
    const literalEnd = skipJsonLiteral(prefix, cursor)
    if (literalEnd !== null) {
      properties.push({ key, value: undefined, unreadableNumber: undefined })
      if (!stepSeparator(literalEnd)) {
        break
      }
      continue
    }
    if (ch === 0x22) {
      const parsedValue = readJsonString(prefix, cursor)
      if (parsedValue === null) {
        break
      }
      properties.push({ key, value: parsedValue.text, unreadableNumber: undefined })
      if (!stepSeparator(parsedValue.end)) {
        break
      }
      continue
    }
    const parsedNumber = readJsonNumber(prefix, cursor, ch)
    if (parsedNumber === null || parsedNumber === UNREADABLE_JSON_NUMBER) {
      if (parsedNumber === UNREADABLE_JSON_NUMBER) {
        properties.push({ key, value: undefined, unreadableNumber: true })
      }
      break
    }
    properties.push({ key, value: parsedNumber.value, unreadableNumber: undefined })
    if (!stepSeparator(parsedNumber.end)) {
      break
    }
  }
  return { properties, complete, containerKey: undefined }
}

export function classifyJsonRpcPrefix(prefix: string): JsonRpcPrefix {
  // Inspect complete top-level fields only; nested result/params must not impersonate JSON-RPC envelope keys.
  const properties = leadingJsonProperties(prefix)
  let method: string | number | undefined
  let hasMethod = false
  let idProperty: LeadingProperty | undefined
  let hasResultOrError = false
  let hasParams = false
  for (let i = 0; i < properties.length; i += 1) {
    const property = properties[i]
    const key = property.key
    if (key === 'method' && !hasMethod) {
      hasMethod = true
      method = property.value
    } else if (key === 'id' && idProperty === undefined) {
      idProperty = property
    } else if (key === 'result' || key === 'error') {
      hasResultOrError = true
    } else if (key === 'params') {
      hasParams = true
    }
  }
  const id = idProperty?.value
  if (typeof method === 'string' && (typeof id === 'number' || typeof id === 'string')) {
    return { kind: 'server-request', id, method }
  }
  if (typeof id === 'number' && hasResultOrError) {
    return { kind: 'response', id }
  }
  // A numeric id cut off by the prefix could belong to any pending call; a cut server request lands
  // here too, since answering a guessed id could cancel another live request.
  if (typeof id === 'number' || idProperty?.unreadableNumber) {
    return { kind: 'response-unknown' }
  }
  if (typeof method === 'string' && hasParams) {
    return { kind: 'notification', method }
  }
  return { kind: 'unknown' }
}

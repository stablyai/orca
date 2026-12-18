import type { AgentJournalStatusItem } from '../journal/agent-session-journal-types'

const FRAME_MESSAGE_KEYS = [
  'additionalDetails',
  'message',
  'text',
  'warning',
  'detail',
  'description',
  'reason',
  'error'
] as const

const FRAME_MESSAGE_KEY_SET: ReadonlySet<string> = new Set(FRAME_MESSAGE_KEYS)
const MAX_TRUNCATED_JSON_STRING_CHARS = 2_048
const JSON_SIMPLE_ESCAPES: Record<string, string> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t'
}

type JsonScanCursor = { source: string; pos: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function directReadableMessage(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim() || undefined
  }
  if (!isRecord(value)) {
    return undefined
  }
  for (const key of FRAME_MESSAGE_KEYS) {
    const entry = value[key]
    if (typeof entry === 'string' && entry.trim().length > 0) {
      return entry.trim()
    }
  }
  return undefined
}

function readableFramePayloadText(payload: unknown, allowTurn = true): string | undefined {
  const direct = directReadableMessage(payload)
  if (direct || !isRecord(payload)) {
    return direct
  }
  for (const key of FRAME_MESSAGE_KEYS) {
    const nested = directReadableMessage(payload[key])
    if (nested) {
      return nested
    }
  }
  if (allowTurn && isRecord(payload.turn)) {
    return readableFramePayloadText(payload.turn, false)
  }
  return undefined
}

function skipJsonWhitespace(cursor: JsonScanCursor): void {
  const { source } = cursor
  while (cursor.pos < source.length) {
    const ch = source[cursor.pos]
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      return
    }
    cursor.pos += 1
  }
}

function dropTrailingHighSurrogate(text: string): string {
  const last = text.length > 0 ? text.charCodeAt(text.length - 1) : 0
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text
}

function readJsonEscape(cursor: JsonScanCursor): string | null | undefined {
  const { source } = cursor
  if (cursor.pos >= source.length) {
    return null
  }
  const esc = source[cursor.pos]
  if (esc === 'u') {
    if (cursor.pos + 4 >= source.length) {
      cursor.pos = source.length
      return null
    }
    const hex = source.slice(cursor.pos + 1, cursor.pos + 5)
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      return undefined
    }
    cursor.pos += 5
    return String.fromCharCode(Number.parseInt(hex, 16))
  }
  const decoded = JSON_SIMPLE_ESCAPES[esc]
  if (decoded === undefined) {
    return undefined
  }
  cursor.pos += 1
  return decoded
}

function readJsonString(
  cursor: JsonScanCursor,
  maxChars: number
): { value: string; closed: boolean; invalid?: boolean } {
  const { source } = cursor
  cursor.pos += 1
  let value = ''
  while (cursor.pos < source.length) {
    const ch = source[cursor.pos]
    if (ch === '"') {
      cursor.pos += 1
      return { value: dropTrailingHighSurrogate(value), closed: true }
    }
    if (ch === '\\') {
      cursor.pos += 1
      const decoded = readJsonEscape(cursor)
      if (decoded === null) {
        return { value: dropTrailingHighSurrogate(value), closed: false }
      }
      if (decoded === undefined) {
        return { value: '', closed: false, invalid: true }
      }
      if (value.length < maxChars) {
        value += decoded
      }
      continue
    }
    if (value.length < maxChars) {
      value += ch
    }
    cursor.pos += 1
  }
  return { value: dropTrailingHighSurrogate(value), closed: false }
}

function skipJsonValue(cursor: JsonScanCursor): boolean {
  skipJsonWhitespace(cursor)
  const { source } = cursor
  if (cursor.pos >= source.length) {
    return false
  }
  const first = source[cursor.pos]
  if (first === '"') {
    const skipped = readJsonString(cursor, 0)
    return skipped.closed && !skipped.invalid
  }
  if (first === '{' || first === '[') {
    let depth = 0
    while (cursor.pos < source.length) {
      const ch = source[cursor.pos]
      if (ch === '"') {
        if (!readJsonString(cursor, 0).closed) {
          return false
        }
        continue
      }
      if (ch === '{' || ch === '[') {
        depth += 1
      } else if (ch === '}' || ch === ']') {
        depth -= 1
        if (depth === 0) {
          cursor.pos += 1
          return true
        }
      }
      cursor.pos += 1
    }
    return false
  }
  const start = cursor.pos
  while (cursor.pos < source.length && !',}] \t\n\r'.includes(source[cursor.pos])) {
    cursor.pos += 1
  }
  return cursor.pos > start && cursor.pos < source.length
}

function readTruncatedJsonObject(
  cursor: JsonScanCursor,
  allowTurn: boolean,
  allowNestedObject: boolean
): Record<string, unknown> | undefined {
  skipJsonWhitespace(cursor)
  const { source } = cursor
  if (source[cursor.pos] !== '{') {
    return undefined
  }
  cursor.pos += 1
  const result: Record<string, unknown> = {}
  while (cursor.pos < source.length) {
    skipJsonWhitespace(cursor)
    if (cursor.pos >= source.length || source[cursor.pos] === '}') {
      cursor.pos += source[cursor.pos] === '}' ? 1 : 0
      return result
    }
    if (source[cursor.pos] !== '"') {
      return undefined
    }
    const key = readJsonString(cursor, 64)
    if (!key.closed) {
      return key.invalid ? undefined : result
    }
    skipJsonWhitespace(cursor)
    if (cursor.pos >= source.length) {
      return result
    }
    if (source[cursor.pos] !== ':') {
      return undefined
    }
    cursor.pos += 1
    skipJsonWhitespace(cursor)
    if (cursor.pos >= source.length) {
      return result
    }
    const next = source[cursor.pos]
    const isMessageKey = FRAME_MESSAGE_KEY_SET.has(key.value)
    const isTurnKey = allowTurn && key.value === 'turn'
    if (isMessageKey && next === '"') {
      const str = readJsonString(cursor, MAX_TRUNCATED_JSON_STRING_CHARS)
      if (str.invalid) {
        return undefined
      }
      result[key.value] = str.value
      if (!str.closed) {
        return result
      }
    } else if (((isMessageKey && allowNestedObject) || isTurnKey) && next === '{') {
      const nested = readTruncatedJsonObject(cursor, false, isTurnKey)
      if (!nested) {
        return undefined
      }
      result[key.value] = nested
    } else if (!skipJsonValue(cursor)) {
      return cursor.pos < source.length ? undefined : result
    }
    skipJsonWhitespace(cursor)
    if (cursor.pos >= source.length) {
      return result
    }
    if (source[cursor.pos] === ',') {
      cursor.pos += 1
    } else if (source[cursor.pos] === '}') {
      cursor.pos += 1
      return result
    } else {
      return undefined
    }
  }
  return result
}

/** Single-pass O(N) reader for JSON objects clipped by payload bounding. */
function truncatedFrameJsonReadableText(trimmed: string): string | undefined {
  const parsed = readTruncatedJsonObject({ source: trimmed, pos: 0 }, true, true)
  return parsed ? readableFramePayloadText(parsed) : undefined
}

/** Readable provider error text from a status row's bounded provider frame payload. */
export function providerFrameReadableText(
  frame: AgentJournalStatusItem['providerFrame']
): string | undefined {
  const head = frame?.payload?.head
  if (typeof head !== 'string') {
    return undefined
  }
  const trimmed = head.trim()
  if (!trimmed) {
    return undefined
  }
  try {
    return readableFramePayloadText(JSON.parse(trimmed))
  } catch {
    if (frame?.payload?.truncated === true && trimmed.startsWith('{')) {
      return truncatedFrameJsonReadableText(trimmed)
    }
    return trimmed.startsWith('{') || trimmed.startsWith('[') ? undefined : trimmed
  }
}

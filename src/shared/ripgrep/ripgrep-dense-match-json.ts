import type { Token } from 'stream-json/core/parser.js'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureCapacityError,
  type JsonTextStructureLimits
} from '../json-stream/json-text-structure-limit'
import { createJsonTokenReader } from '../json-stream/json-token-reader'

export type RipgrepMatchMessage = {
  type?: string
  data?: {
    path?: { text?: string }
    lines?: { text?: string; bytes?: string }
    line_number?: number
    submatches?: { start: number; end: number }[]
  }
}

export function parseRipgrepMatchJson(
  line: string,
  maxMatches: number,
  limits: JsonTextStructureLimits
): RipgrepMatchMessage {
  try {
    assertJsonTextStructureWithinLimits(line, limits)
    return JSON.parse(line)
  } catch (error) {
    if (
      !(error instanceof JsonTextStructureCapacityError) ||
      error.resource !== 'structuralTokens'
    ) {
      throw error
    }
    return parseDenseRipgrepMatchJson(line, maxMatches, limits.nestingDepth)
  }
}

type RipgrepJsonFrame = {
  kind: 'object' | 'array'
  context: 'root' | 'data' | 'path' | 'lines' | 'matches' | 'match' | null
  key?: string
  values: number
  keys?: Set<string>
  start?: number
  end?: number
}

/** Which part of the rg record an object or array opening inside `parent` is; null for one that is not read. */
function openedContext(
  parent: RipgrepJsonFrame | undefined,
  kind: RipgrepJsonFrame['kind']
): RipgrepJsonFrame['context'] {
  const isObject = kind === 'object'
  if (!parent) {
    return isObject ? 'root' : null
  }
  switch (parent.context) {
    case 'root':
      return isObject && parent.key === 'data' ? 'data' : null
    case 'data':
      if (isObject && (parent.key === 'lines' || parent.key === 'path')) {
        return parent.key
      }
      return !isObject && parent.key === 'submatches' ? 'matches' : null
    case 'matches':
      if (!isObject) {
        throw new SyntaxError('Invalid rg submatch')
      }
      return 'match'
    case 'path':
    case 'lines':
    case 'match':
    case null:
      return null
  }
}

/** Puts a string or number the record is read for where it belongs; any other value is dropped. */
function keepScalar(
  result: RipgrepMatchMessage,
  data: NonNullable<RipgrepMatchMessage['data']>,
  frame: RipgrepJsonFrame | undefined,
  token: Token
): void {
  if (token.name === 'numberValue') {
    const value = Number(token.value)
    if (frame?.context === 'match' && (frame.key === 'start' || frame.key === 'end')) {
      frame[frame.key] = value
    } else if (frame?.context === 'data' && frame.key === 'line_number') {
      data.line_number = value
    }
  } else if (token.name === 'stringValue') {
    if (frame?.context === 'root' && frame.key === 'type') {
      result.type = token.value
    } else if (frame?.context === 'path' && frame.key === 'text') {
      data.path = { text: token.value }
    } else if (frame?.context === 'lines' && (frame.key === 'text' || frame.key === 'bytes')) {
      data.lines ??= {}
      data.lines[frame.key] = token.value
    }
  }
}

/** Dense rg records retain only the requested ranges while validating the entire record. */
function parseDenseRipgrepMatchJson(
  line: string,
  maxMatches: number,
  nestingDepth: number
): RipgrepMatchMessage {
  const data: NonNullable<RipgrepMatchMessage['data']> = { submatches: [] }
  const result: RipgrepMatchMessage = { data }
  const frames: RipgrepJsonFrame[] = []
  let elementTokens = 0
  const countTokens = (amount = 1): void => {
    if (frames.length >= 4 && (elementTokens += amount) > 32 * 1024) {
      throw new Error('rg submatch structure exceeds limit')
    }
  }
  const parser = createJsonTokenReader((token) => {
    const current = frames.at(-1)
    if (token.name === 'keyValue') {
      if (!current || current.kind !== 'object') {
        throw new SyntaxError('Unexpected rg object key')
      }
      if (current.values++ > 0) {
        countTokens()
      }
      // Packed tokens omit commas and colons; include them in the existing structure budget.
      countTokens(2)
      current.key = token.value
      if (current.keys?.has(token.value)) {
        throw new SyntaxError('Duplicate rg object key')
      }
      current.keys?.add(token.value)
      if ((current.keys?.size ?? 0) > 128) {
        throw new Error('Too many rg record fields')
      }
      return
    }
    if (token.name === 'endObject' || token.name === 'endArray') {
      const frame = frames.pop()
      countTokens()
      if (frame?.context === 'match') {
        if (typeof frame.start !== 'number' || typeof frame.end !== 'number') {
          throw new SyntaxError('Invalid rg submatch')
        }
        if (data.submatches && data.submatches.length < maxMatches) {
          data.submatches.push({ start: frame.start, end: frame.end })
        }
      }
      return
    }
    if (current?.kind === 'array' && current.values++ > 0) {
      countTokens()
    }
    if (current?.context === 'match' && (current.key === 'start' || current.key === 'end')) {
      current[current.key] = undefined
    }
    if (token.name === 'startObject' || token.name === 'startArray') {
      const kind = token.name === 'startObject' ? 'object' : 'array'
      const context = openedContext(current, kind)
      frames.push({
        kind,
        context,
        values: 0,
        keys: kind === 'object' && frames.length < 2 ? new Set() : undefined
      })
      if (frames.length > nestingDepth) {
        throw new Error('rg record nesting exceeds limit')
      }
      if (frames.length === 4) {
        elementTokens = 0
      }
      countTokens()
      return
    }
    countTokens()
    if (current?.context === 'matches') {
      throw new SyntaxError('Invalid rg submatch')
    }
    keepScalar(result, data, current, token)
  }, 8 * 1024)
  parser.write(line)
  parser.end()
  return result
}

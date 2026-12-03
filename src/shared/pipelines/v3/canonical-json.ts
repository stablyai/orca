import { sha256 } from '../../hashing/sha256'

export type PipelineJson = null | boolean | number | string | PipelineJson[] | PipelineJsonObject
export type PipelineJsonObject = { [key: string]: PipelineJson }
export const PIPELINE_JSON_CODEC = 'canonical-json@1' as const
export const PIPELINE_JSON_MAX_BYTES = 262144
const MAX_DEPTH = 64
const utf8 = new TextEncoder()
const surrogate = /[\uD800-\uDFFF]/u

export function pipelineJsonObject(value: unknown): value is PipelineJsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
}

function assertScalar(text: string): void {
  if (surrogate.test(text)) {
    throw new Error('invalid_unicode_scalar')
  }
}

function boundedText(text: string): string {
  if (
    text.length === 0 ||
    text.length > PIPELINE_JSON_MAX_BYTES ||
    utf8.encode(text).byteLength > PIPELINE_JSON_MAX_BYTES
  ) {
    throw new Error('invalid_json_size')
  }
  assertScalar(text)
  return text
}

export function decodePipelineJsonUtf8(bytes: Uint8Array): string {
  if (bytes.byteLength === 0 || bytes.byteLength > PIPELINE_JSON_MAX_BYTES) {
    throw new Error('invalid_json_size')
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  if (text.startsWith('\uFEFF')) {
    throw new Error('invalid_json_bom')
  }
  return text
}

export function decodePipelineJson(input: string | Uint8Array): PipelineJson {
  const text = typeof input === 'string' ? boundedText(input) : decodePipelineJsonUtf8(input)
  if (text.startsWith('\uFEFF')) {
    throw new Error('invalid_json_bom')
  }
  let offset = 0
  const token = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = offset
    const match = pattern.exec(text)
    if (match) {
      offset = pattern.lastIndex
    }
    return match?.[0]
  }
  const whitespace = () => token(/[ \n\r\t]*/y)
  const take = (character: string) => {
    whitespace()
    if (text[offset] !== character) {
      return false
    }
    offset += 1
    return true
  }
  const invalid = (): never => {
    throw new Error(`invalid_json at character ${offset}`)
  }
  const string = (): string => {
    // oxlint-disable-next-line eslint/no-control-regex -- JSON forbids literal C0 controls inside strings.
    const raw = token(/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y)
    if (raw === undefined) {
      return invalid()
    }
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'string') {
      return invalid()
    }
    assertScalar(value)
    return value
  }
  const value = (depth: number): PipelineJson => {
    if (depth > MAX_DEPTH) {
      throw new Error('invalid_json_depth')
    }
    whitespace()
    if (take('{')) {
      const entries: [string, PipelineJson][] = []
      const keys = new Set<string>()
      if (!take('}')) {
        do {
          whitespace()
          const key = string()
          if (keys.has(key)) {
            throw new Error('duplicate_key')
          }
          keys.add(key)
          if (!take(':')) {
            return invalid()
          }
          entries.push([key, value(depth + 1)])
        } while (take(','))
        if (!take('}')) {
          return invalid()
        }
      }
      return Object.fromEntries(entries)
    }
    if (take('[')) {
      const items: PipelineJson[] = []
      if (!take(']')) {
        do {
          items.push(value(depth + 1))
        } while (take(','))
        if (!take(']')) {
          return invalid()
        }
      }
      return items
    }
    if (text[offset] === '"') {
      return string()
    }
    const literal = token(/true|false|null/y)
    if (literal) {
      return literal === 'null' ? null : literal === 'true'
    }
    const number = token(/[-0-9.eE+]+/y)
    if (!number) {
      return invalid()
    }
    if (!/^-?(0|[1-9][0-9]*)$/.test(number)) {
      throw new Error('invalid_number_token')
    }
    const magnitude = number.startsWith('-') ? number.slice(1) : number
    if (magnitude.length > 16 || (magnitude.length === 16 && magnitude > '9007199254740991')) {
      throw new Error('invalid_number_range')
    }
    return Number(number) || 0
  }
  const decoded = value(0)
  whitespace()
  return offset === text.length ? decoded : invalid()
}

export function encodePipelineJson(input: unknown): string {
  const chunks: string[] = []
  let length = 0
  const append = (text: string) => {
    length += utf8.encode(text).byteLength
    if (length > PIPELINE_JSON_MAX_BYTES) {
      throw new Error('invalid_json_size')
    }
    chunks.push(text)
  }
  const string = (text: string) => {
    if (text.length > PIPELINE_JSON_MAX_BYTES) {
      throw new Error('invalid_json_size')
    }
    assertScalar(text)
    append(JSON.stringify(text))
  }
  const member = (
    container: PipelineJsonObject | readonly unknown[],
    key: string,
    depth: number
  ) => {
    const descriptor = Object.getOwnPropertyDescriptor(container, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) {
      throw new Error('invalid_json_value')
    }
    encode(descriptor.value, depth + 1)
  }
  const encode = (value: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) {
      throw new Error('invalid_json_depth')
    }
    if (typeof value === 'string') {
      string(value)
    } else if (value === null || typeof value === 'boolean' || Number.isSafeInteger(value)) {
      append(String(value))
    } else if (Array.isArray(value)) {
      if (
        Reflect.ownKeys(value).length !== value.length + 1 ||
        value.length > PIPELINE_JSON_MAX_BYTES
      ) {
        throw new Error('invalid_json_value')
      }
      append('[')
      for (let index = 0; index < value.length; index++) {
        if (index > 0) {
          append(',')
        }
        member(value, String(index), depth)
      }
      append(']')
    } else if (pipelineJsonObject(value)) {
      const keys = Object.keys(value).sort()
      if (Reflect.ownKeys(value).length !== keys.length) {
        throw new Error('invalid_json_value')
      }
      append('{')
      for (const [index, key] of keys.entries()) {
        if (index > 0) {
          append(',')
        }
        string(key)
        append(':')
        member(value, key, depth)
      }
      append('}')
    } else {
      throw new Error('invalid_json_value')
    }
  }
  encode(input, 0)
  return chunks.join('')
}

export function digestPipelineJson(input: unknown): string {
  return Array.from(sha256(utf8.encode(encodePipelineJson(input))), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

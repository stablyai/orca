const TAG = '__orca_sc__'

const TYPED_ARRAY_CTORS = new Map<string, new (buffer: ArrayBuffer) => ArrayBufferView>([
  ['Int8Array', Int8Array],
  ['Uint8Array', Uint8Array],
  ['Uint8ClampedArray', Uint8ClampedArray],
  ['Int16Array', Int16Array],
  ['Uint16Array', Uint16Array],
  ['Int32Array', Int32Array],
  ['Uint32Array', Uint32Array],
  ['Float32Array', Float32Array],
  ['Float64Array', Float64Array],
  ['BigInt64Array', BigInt64Array],
  ['BigUint64Array', BigUint64Array]
])

const ERROR_CTORS = new Map<string, ErrorConstructor>([
  ['Error', Error],
  ['TypeError', TypeError],
  ['RangeError', RangeError],
  ['SyntaxError', SyntaxError],
  ['ReferenceError', ReferenceError],
  ['URIError', URIError],
  ['EvalError', EvalError]
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function bytesToBase64(buffer: ArrayBufferLike, byteOffset: number, byteLength: number): string {
  return Buffer.from(buffer, byteOffset, byteLength).toString('base64')
}

function base64ToAlignedArrayBuffer(base64: string): ArrayBuffer {
  const bytes = Buffer.from(base64, 'base64')
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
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

function mapArrayCow(items: unknown[], transform: (item: unknown) => unknown): unknown[] {
  let copy: unknown[] | null = null
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    const next = transform(item)
    if (next !== item && copy === null) {
      copy = items.slice(0, i)
    }
    if (copy !== null) {
      copy.push(next)
    }
  }
  return copy ?? items
}

function mapRecordCow(
  record: Record<string, unknown>,
  transform: (value: unknown) => unknown
): Record<string, unknown> {
  let copy: Record<string, unknown> | null = null
  const keys = Object.keys(record)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!
    const prop = record[key]
    const next = transform(prop)
    if (next !== prop && copy === null) {
      copy = {}
      for (let j = 0; j < i; j += 1) {
        const prev = keys[j]!
        setOwnProperty(copy, prev, record[prev])
      }
    }
    if (copy !== null) {
      setOwnProperty(copy, key, next)
    }
  }
  return copy ?? record
}

function encodeError(error: Error, ancestors: Set<object>): Record<string, unknown> {
  const encoded: Record<string, unknown> = { [TAG]: 'Error', n: error.name, m: error.message }
  if (typeof error.stack === 'string') {
    encoded.s = error.stack
  }
  if ('code' in error && error.code !== undefined) {
    encoded.c = encodeValue(error.code, ancestors)
  }
  if ('cause' in error && error.cause !== undefined) {
    encoded.cause = encodeValue(error.cause, ancestors)
  }
  return encoded
}

function decodeError(raw: Record<string, unknown>): Error {
  const name = typeof raw.n === 'string' ? raw.n : 'Error'
  const Ctor = ERROR_CTORS.get(name) ?? Error
  const error = new Ctor(typeof raw.m === 'string' ? raw.m : '')
  if (error.name !== name) {
    error.name = name
  }
  if (typeof raw.s === 'string') {
    error.stack = raw.s
  }
  if ('c' in raw) {
    Object.defineProperty(error, 'code', {
      value: decodeStructuredValue(raw.c),
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
  if ('cause' in raw) {
    Object.defineProperty(error, 'cause', {
      value: decodeStructuredValue(raw.cause),
      writable: true,
      enumerable: false,
      configurable: true
    })
  }
  return error
}

function decodeTaggedObject(raw: Record<string, unknown>, tag: string): unknown {
  const b64 = typeof raw.b === 'string' ? raw.b : ''
  switch (tag) {
    case 'Undef':
      return undefined
    case 'NaN':
      return Number.NaN
    case 'Inf':
      return Number.POSITIVE_INFINITY
    case '-Inf':
      return Number.NEGATIVE_INFINITY
    case '-0':
      return -0
    case 'BigInt':
      return typeof raw.v === 'string' ? BigInt(raw.v) : 0n
    case 'Date':
      return new Date(typeof raw.v === 'number' ? raw.v : Number.NaN)
    case 'RegExp':
      return new RegExp(
        typeof raw.s === 'string' ? raw.s : '',
        typeof raw.f === 'string' ? raw.f : ''
      )
    case 'Map': {
      const map = new Map<unknown, unknown>()
      if (Array.isArray(raw.v)) {
        for (const entry of raw.v) {
          if (Array.isArray(entry) && entry.length >= 2) {
            map.set(decodeStructuredValue(entry[0]), decodeStructuredValue(entry[1]))
          }
        }
      }
      return map
    }
    case 'Set': {
      const set = new Set<unknown>()
      if (Array.isArray(raw.v)) {
        for (const item of raw.v) {
          set.add(decodeStructuredValue(item))
        }
      }
      return set
    }
    case 'Buffer':
      return Buffer.from(b64, 'base64')
    case 'ArrayBuffer':
      return base64ToAlignedArrayBuffer(b64)
    case 'DataView':
      return new DataView(base64ToAlignedArrayBuffer(b64))
    case 'TypedArray': {
      const Ctor =
        (typeof raw.k === 'string' ? TYPED_ARRAY_CTORS.get(raw.k) : undefined) ?? Uint8Array
      return new Ctor(base64ToAlignedArrayBuffer(b64))
    }
    case 'Error':
      return decodeError(raw)
    case 'Obj': {
      const result: Record<string, unknown> = {}
      if (Array.isArray(raw.v)) {
        for (const entry of raw.v) {
          if (Array.isArray(entry) && typeof entry[0] === 'string') {
            setOwnProperty(result, entry[0], decodeStructuredValue(entry[1]))
          }
        }
      }
      return result
    }
    default:
      return raw
  }
}

function encodeValue(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (value === undefined) {
    return { [TAG]: 'Undef' }
  }
  if (typeof value === 'number') {
    if (Number.isNaN(value)) {
      return { [TAG]: 'NaN' }
    }
    if (value === Number.POSITIVE_INFINITY) {
      return { [TAG]: 'Inf' }
    }
    if (value === Number.NEGATIVE_INFINITY) {
      return { [TAG]: '-Inf' }
    }
    return Object.is(value, -0) ? { [TAG]: '-0' } : value
  }
  if (typeof value === 'bigint') {
    return { [TAG]: 'BigInt', v: value.toString() }
  }
  if (typeof value !== 'object') {
    return value
  }
  if (value instanceof Date) {
    const ms = value.getTime()
    return { [TAG]: 'Date', v: Number.isNaN(ms) ? null : ms }
  }
  if (value instanceof RegExp) {
    return { [TAG]: 'RegExp', s: value.source, f: value.flags }
  }
  if (Buffer.isBuffer(value)) {
    return { [TAG]: 'Buffer', b: value.toString('base64') }
  }
  if (value instanceof DataView) {
    return { [TAG]: 'DataView', b: bytesToBase64(value.buffer, value.byteOffset, value.byteLength) }
  }
  if (ArrayBuffer.isView(value)) {
    return {
      [TAG]: 'TypedArray',
      k: value.constructor.name,
      b: bytesToBase64(value.buffer, value.byteOffset, value.byteLength)
    }
  }
  if (value instanceof ArrayBuffer) {
    return { [TAG]: 'ArrayBuffer', b: bytesToBase64(value, 0, value.byteLength) }
  }
  if (ancestors.has(value)) {
    throw new TypeError('Converting circular structure to structured JSON')
  }
  ancestors.add(value)
  try {
    const recurse = (child: unknown): unknown => encodeValue(child, ancestors)
    if (Array.isArray(value)) {
      return mapArrayCow(value, recurse)
    }
    if (value instanceof Map) {
      return {
        [TAG]: 'Map',
        v: Array.from(value.entries(), ([k, v]) => [recurse(k), recurse(v)])
      }
    }
    if (value instanceof Set) {
      return { [TAG]: 'Set', v: Array.from(value.values(), recurse) }
    }
    if (value instanceof Error) {
      return encodeError(value, ancestors)
    }
    if (!isRecord(value)) {
      return value
    }
    // Escape plain objects that happen to contain our sentinel key so user payloads never collide.
    if (Object.hasOwn(value, TAG)) {
      return { [TAG]: 'Obj', v: Object.keys(value).map((key) => [key, recurse(value[key])]) }
    }
    return mapRecordCow(value, recurse)
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Copy-on-write transform preserving structured-clone values (Map, Set, Date, RegExp, typed arrays,
 * Buffers, BigInt, Error, special numbers, undefined) across JSON IPC between Node/Electron and Bun.
 * Plain JSON-safe trees return their original reference with zero allocation.
 */
export function encodeStructuredValue(value: unknown): unknown {
  return encodeValue(value, new Set<object>())
}

/** Inverse of `encodeStructuredValue`; copy-on-write with zero allocation for plain JSON trees. */
export function decodeStructuredValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return mapArrayCow(value, decodeStructuredValue)
  }
  if (!isRecord(value)) {
    return value
  }
  if (Object.hasOwn(value, TAG) && typeof value[TAG] === 'string') {
    return decodeTaggedObject(value, value[TAG])
  }
  return mapRecordCow(value, decodeStructuredValue)
}

export function stringifyStructuredJson(value: unknown): string {
  return JSON.stringify(encodeStructuredValue(value))
}

export function parseStructuredJson(text: string): unknown {
  // Fast path plain JSON payloads that cannot contain any encoded tag (even unicode-escaped).
  const parsed: unknown = JSON.parse(text)
  return !text.includes(TAG) && !text.includes('\\u') ? parsed : decodeStructuredValue(parsed)
}

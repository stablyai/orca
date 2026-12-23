import { describe, expect, it } from 'vitest'
import {
  decodeStructuredValue,
  encodeStructuredValue,
  parseStructuredJson,
  stringifyStructuredJson
} from './structured-json-codec'

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Expected decoded object')
  }
  return Object.fromEntries(Object.entries(value))
}

describe('structured-json-codec', () => {
  it('round-trips structured-clone types including Map, Set, Date, RegExp, typed arrays, BigInt, Error, and special primitives', () => {
    const original = {
      workingHelpers: new Map<string, string | null>([
        ['helper-1', null],
        ['helper-2', 'parent-1']
      ]),
      settledHelpers: new Set(['helper-3', 'helper-4']),
      nestedMap: new Map<unknown, unknown>([
        [1, new Set([undefined, 'x', Number.NaN])],
        ['u', undefined]
      ]),
      createdAt: new Date('2026-12-16T01:14:00.000Z'),
      invalidDate: new Date(Number.NaN),
      pattern: /codex-\d+/gi,
      bytes: new Uint8Array([0, 127, 255]),
      floats: new Float64Array([1.5, -2.25]),
      buf: Buffer.from('orca-bun-aot', 'utf8'),
      view: new DataView(new Uint8Array([1, 2, 3, 4]).buffer),
      rawBuf: new Uint8Array([9, 8, 7]).buffer,
      big: 9007199254740993123456n,
      err: Object.assign(new TypeError('bad helper'), { code: 'E_HELPER', cause: 'root-cause' }),
      undefProp: undefined,
      arrWithUndef: [
        1,
        undefined,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -0
      ]
    }

    const decoded = parseStructuredJson(stringifyStructuredJson(original))
    const result = expectRecord(decoded)

    expect(result.workingHelpers).toBeInstanceOf(Map)
    if (result.workingHelpers instanceof Map) {
      expect([...result.workingHelpers.keys()]).toEqual(['helper-1', 'helper-2'])
      expect(result.workingHelpers.get('helper-1')).toBeNull()
      expect(result.workingHelpers.get('helper-2')).toBe('parent-1')
    }

    expect(result.settledHelpers).toBeInstanceOf(Set)
    if (result.settledHelpers instanceof Set) {
      expect([...result.settledHelpers]).toEqual(['helper-3', 'helper-4'])
    }

    expect(result.nestedMap).toBeInstanceOf(Map)
    if (result.nestedMap instanceof Map) {
      expect(result.nestedMap.has('u')).toBe(true)
      expect(result.nestedMap.get('u')).toBeUndefined()
      const nestedSet = result.nestedMap.get(1)
      expect(nestedSet).toBeInstanceOf(Set)
      if (nestedSet instanceof Set) {
        expect(nestedSet.has(undefined)).toBe(true)
        expect(nestedSet.has('x')).toBe(true)
        expect(nestedSet.has(Number.NaN)).toBe(true)
      }
    }

    expect(result.createdAt).toBeInstanceOf(Date)
    if (result.createdAt instanceof Date) {
      expect(result.createdAt.toISOString()).toBe('2026-12-16T01:14:00.000Z')
    }
    expect(result.invalidDate).toBeInstanceOf(Date)
    if (result.invalidDate instanceof Date) {
      expect(Number.isNaN(result.invalidDate.getTime())).toBe(true)
    }

    expect(result.pattern).toBeInstanceOf(RegExp)
    if (result.pattern instanceof RegExp) {
      expect(result.pattern.source).toBe('codex-\\d+')
      expect(result.pattern.flags).toBe('gi')
    }

    expect(result.bytes).toBeInstanceOf(Uint8Array)
    if (result.bytes instanceof Uint8Array) {
      expect([...result.bytes]).toEqual([0, 127, 255])
    }
    expect(result.floats).toBeInstanceOf(Float64Array)
    if (result.floats instanceof Float64Array) {
      expect([...result.floats]).toEqual([1.5, -2.25])
    }
    expect(Buffer.isBuffer(result.buf)).toBe(true)
    if (Buffer.isBuffer(result.buf)) {
      expect(result.buf.toString('utf8')).toBe('orca-bun-aot')
    }
    expect(result.view).toBeInstanceOf(DataView)
    if (result.view instanceof DataView) {
      expect(result.view.getUint32(0)).toBe(0x01020304)
    }
    expect(result.rawBuf).toBeInstanceOf(ArrayBuffer)
    if (result.rawBuf instanceof ArrayBuffer) {
      expect([...new Uint8Array(result.rawBuf)]).toEqual([9, 8, 7])
    }

    expect(result.big).toBe(9007199254740993123456n)
    expect(result.err).toBeInstanceOf(TypeError)
    if (result.err instanceof TypeError) {
      expect(result.err.message).toBe('bad helper')
      expect('code' in result.err ? result.err.code : undefined).toBe('E_HELPER')
      expect('cause' in result.err ? result.err.cause : undefined).toBe('root-cause')
    }

    expect('undefProp' in result).toBe(true)
    expect(result.undefProp).toBeUndefined()
    expect(Array.isArray(result.arrWithUndef)).toBe(true)
    if (Array.isArray(result.arrWithUndef)) {
      expect(result.arrWithUndef[0]).toBe(1)
      expect(result.arrWithUndef[1]).toBeUndefined()
      expect(Number.isNaN(result.arrWithUndef[2])).toBe(true)
      expect(result.arrWithUndef[3]).toBe(Number.POSITIVE_INFINITY)
      expect(result.arrWithUndef[4]).toBe(Number.NEGATIVE_INFINITY)
      expect(Object.is(result.arrWithUndef[5], -0)).toBe(true)
    }

    expect(parseStructuredJson(stringifyStructuredJson(undefined))).toBeUndefined()
  })

  it('escapes user objects containing the sentinel key without colliding with tagged types', () => {
    const spoofed = {
      __orca_sc__: 'Map',
      v: 'not-a-map',
      nested: { __orca_sc__: 'Undef', extra: new Set(['ok']) }
    }
    const roundTripped = parseStructuredJson(stringifyStructuredJson(spoofed))
    expect(roundTripped).toEqual(spoofed)
    expect(roundTripped).not.toBeInstanceOf(Map)
  })

  it('preserves own __proto__ keys without mutating prototypes and rejects circular input', () => {
    const withProto = JSON.parse('{"__proto__":{"polluted":1},"__orca_sc__":"ordinary"}')
    const decoded = parseStructuredJson(stringifyStructuredJson(withProto))
    expect(typeof decoded).toBe('object')
    expect(decoded).not.toBeNull()
    if (typeof decoded === 'object' && decoded !== null) {
      expect(Object.hasOwn(decoded, '__proto__')).toBe(true)
      expect('polluted' in decoded).toBe(false)
      expect(Object.getOwnPropertyDescriptor(decoded, '__proto__')?.value).toEqual({ polluted: 1 })
    }

    const cyclic: Record<string, unknown> = { ok: true }
    cyclic.self = cyclic
    expect(() => encodeStructuredValue(cyclic)).toThrow(TypeError)
  })

  it('decodes unicode-escaped sentinel keys instead of bypassing decoding on the fast path', () => {
    const escaped = '{"\\u005f_orca_sc__":"Set","v":["a","b"]}'
    const decoded = parseStructuredJson(escaped)
    expect(decoded).toBeInstanceOf(Set)
    if (decoded instanceof Set) {
      expect([...decoded]).toEqual(['a', 'b'])
    }
  })

  it('keeps plain JSON-safe objects and arrays zero-allocation (identity-preserving)', () => {
    const plain = { type: 'json-message', json: '{"ok":true}', more: false, seq: 42, tags: ['a'] }
    expect(encodeStructuredValue(plain)).toBe(plain)
    expect(decodeStructuredValue(plain)).toBe(plain)
  })
})

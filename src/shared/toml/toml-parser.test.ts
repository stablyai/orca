import { describe, expect, it } from 'vitest'
import { TomlDate } from './toml-date'
import { TomlError } from './toml-error'
import { parseToml } from './toml-parser'

describe('parseToml', () => {
  it('parses BOM, tables, dotted keys, arrays of tables, inline tables, and escapes', () => {
    const doc = [
      '\uFEFFtitle = "hello \\b\\t\\n\\f\\r\\e\\"\\\\\\x41\\u00e9\\U0001f680"',
      "literal = 'C:\\Users\\dev'",
      'multi = """\r\nline1\\\r\n   line2"""""',
      'multiQuotesAfterEscape = """foo\\\n""""',
      'multiTwoQuotesAfterEscape = """foo\\\n   """""',
      'a.b.c = 42',
      'inline = { x = 1, y.z = [true, false, +inf, -inf, nan,], }',
      '[projects."/repo/app"]',
      'trust_level = "trusted"',
      '[[items]]',
      'name = "first"',
      '[[items]]',
      'name = "second"'
    ].join('\r\n')

    const parsed = parseToml(doc)
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    expect(parsed.title).toBe('hello \b\t\n\f\r\x1b"\\Aé🚀')
    expect(parsed.literal).toBe('C:\\Users\\dev')
    expect(parsed.multi).toBe('line1line2""')
    expect(parsed.multiQuotesAfterEscape).toBe('foo"')
    expect(parsed.multiTwoQuotesAfterEscape).toBe('foo""')
    expect(parsed.a).toEqual({ b: { c: 42 } })
    expect(parsed.projects).toEqual({ '/repo/app': { trust_level: 'trusted' } })
    expect(parsed.items).toEqual([{ name: 'first' }, { name: 'second' }])
    expect(parsed.inline).toEqual({
      x: 1,
      y: { z: [true, false, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN] }
    })
  })

  it('handles base-N integers, underscores, signed zeros, and integersAsBigInt modes', () => {
    const safe = parseToml(
      'neg = -0\npos = +0\nnegf = -0.0\nhex = 0xdead_beef\noct = 0o755\nbin = 0b1010_0101\nmax = 9007199254740991'
    )
    expect(Object.is(safe.neg, 0)).toBe(true)
    expect(Object.is(safe.pos, 0)).toBe(true)
    expect(Object.is(safe.negf, -0)).toBe(true)
    expect(safe.hex).toBe(0xdeadbeef)
    expect(safe.oct).toBe(0o755)
    expect(safe.bin).toBe(0b10100101)
    expect(safe.max).toBe(9007199254740991)

    expect(() => parseToml('big = 9007199254740992')).toThrow(TomlError)
    expect(
      parseToml('big = 9007199254740992\nsmall = 7', { integersAsBigInt: 'asNeeded' })
    ).toEqual({
      big: 9007199254740992n,
      small: 7
    })
    expect(parseToml('n = -5\nz = -0\nh = 0xff', { integersAsBigInt: true })).toEqual({
      n: -5n,
      z: 0n,
      h: 255n
    })
  })

  it('parses offset datetimes, local datetimes, local dates, and local times as TomlDate', () => {
    const asTomlDate = (value: unknown): TomlDate => {
      expect(value).toBeInstanceOf(TomlDate)
      if (!(value instanceof TomlDate)) {
        throw new Error('Expected TomlDate')
      }
      return value
    }
    const parsed = parseToml(
      [
        'odt = 2026-12-30T10:15:30.250+05:30',
        'space = 2026-12-30 10:15:30Z',
        'ldt = 2026-12-30T10:15:30',
        'ld = 2026-12-30',
        'lt = 10:15:30.500',
        'ltShort = 10:15'
      ].join('\n')
    )
    const odt = asTomlDate(parsed.odt)
    expect(odt.isDateTime()).toBe(true)
    expect(odt.isLocal()).toBe(false)
    expect(odt.toISOString()).toBe('2026-12-30T10:15:30.250+05:30')
    expect(asTomlDate(parsed.space).toISOString()).toBe('2026-12-30T10:15:30.000Z')
    const ldt = asTomlDate(parsed.ldt)
    expect(ldt.isLocal()).toBe(true)
    expect(ldt.toISOString()).toBe('2026-12-30T10:15:30.000')
    const ld = asTomlDate(parsed.ld)
    expect(ld.isDate()).toBe(true)
    expect(ld.toISOString()).toBe('2026-12-30')
    const lt = asTomlDate(parsed.lt)
    expect(lt.isTime()).toBe(true)
    expect(lt.toISOString()).toBe('10:15:30.500')
    expect(asTomlDate(parsed.ltShort).toISOString()).toBe('10:15:00.000')
  })

  it('enforces unsafeKeyBehaviour without leaking dropped sections into prior tables', () => {
    const doc = [
      '__proto__ = 1',
      'constructor = 2',
      '[good]',
      'x = 1',
      '[__proto__]',
      'x = 2',
      'y.z = 3',
      '[after]',
      'inline = { __proto__ = 1, constructor = 2, nested.__proto__ = 3, ok = 3 }',
      'ghost.__proto__ = 1',
      '[ghost]',
      'y = 2',
      '[phantom.__proto__]',
      'z = 3'
    ].join('\n')

    expect(parseToml(doc, { unsafeKeyBehaviour: 'drop' })).toEqual({
      good: { x: 1 },
      after: { inline: { ok: 3 } },
      ghost: { y: 2 }
    })
    expect(() => parseToml(doc, { unsafeKeyBehaviour: 'throw' })).toThrow(TomlError)
  })

  it('rejects excessive nesting, redefinitions, surrogates, control chars, and malformed syntax', () => {
    expect(() => parseToml('a = [[1]]', { maxDepth: 1 })).toThrow(TomlError)
    expect(parseToml('a = [[1]]', { maxDepth: 2 })).toEqual({ a: [[1]] })
    expect(() => parseToml('a = [1]', { maxDepth: -1 })).toThrow(TomlError)
    expect(() => parseToml('a = [1]', { maxDepth: Number.NaN })).toThrow(TomlError)
    expect(() => parseToml('a = [[1]]', { maxDepth: 1.5 })).toThrow(TomlError)
    expect(parseToml('a = [1]', { maxDepth: 1.5 })).toEqual({ a: [1] })
    expect(() => parseToml('a = { b = { c = 1 } }', { maxDepth: 1 })).toThrow(TomlError)

    const invalid = [
      'a = 1\na = 2',
      'a = 1\na.b = 2',
      '[a]\nx = 1\n[a]\ny = 2',
      '[a]\nb.c = 1\n[a.b]\nd = 2',
      'a = { b = { c = 1 }, b.d = 2 }',
      'a = "\\uD800"',
      'a = "\\U00110000"',
      'a = "bad\x00char"',
      '# bad\x7fcomment',
      'a = 01',
      'a = 1__2',
      'a = 1_',
      'a = 2026-13-01',
      'a = 2026-02-29',
      'a = 1900-02-29',
      'a = 2026-04-31',
      'a = 2026- 1-01',
      'a = 2026-01- 1',
      'a = 24:00:00',
      'a = 10:15.5',
      'a = 1 b = 2'
    ]
    for (const bad of invalid) {
      expect(() => parseToml(bad), bad).toThrow(TomlError)
    }
  })
})

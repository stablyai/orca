import { describe, expect, it } from 'vitest'
import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  format,
  getNodeValue,
  modify,
  parse,
  parseTree,
  stripComments,
  visit,
  type ParseError
} from './jsonc'

describe('jsonc parser', () => {
  it('defines __proto__ as an own enumerable property without altering the prototype chain', () => {
    const errors: ParseError[] = []
    const parsed = parse('{"__proto__":{"polluted":true},"ok":1}', errors)
    expect(errors).toEqual([])
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('Expected parsed object')
    }
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(parsed, '__proto__')?.value).toEqual({ polluted: true })
    expect(Object.getOwnPropertyDescriptor(parsed, 'polluted')).toBeUndefined()
  })

  it('keeps comment offsets exact in stripComments and bounds unclosed block comments to text length', () => {
    const text = '{\n  "a": 1, // note\n  /* multi\n     line */\n  "b": 2\n}'
    const replaced = stripComments(text, ' ')
    expect(replaced.length).toBe(text.length)
    expect(JSON.parse(replaced)).toEqual({ a: 1, b: 2 })
    expect(JSON.parse(stripComments(text))).toEqual({ a: 1, b: 2 })

    for (const unclosed of ['/*', '/*a', '/*\r\n']) {
      const scanner = createScanner(unclosed, false)
      expect(scanner.scan()).toBe(13)
      expect(scanner.getPosition()).toBe(unclosed.length)
      expect(scanner.getTokenLength()).toBe(unclosed.length)
      expect(scanner.getTokenError()).toBe(1)
    }
  })

  it('parses numbers, escapes, trailing commas, and recovers on malformed inputs', () => {
    const errors: ParseError[] = []
    const doc = `{
      // line comment
      "int": -123456789012345,
      "big": 1234567890123456,
      "negZero": -0,
      "float": 3.5e-2,
      "escaped": "a\\nb\\t\\u0041\\"\\\\",
      "arr": [true, false, null,],
    }`
    const value = parse(doc, errors, { allowTrailingComma: true })
    expect(errors).toEqual([])
    expect(value).toEqual({
      int: -123456789012345,
      big: 1234567890123456,
      negZero: -0,
      float: 0.035,
      escaped: 'a\nb\tA"\\',
      arr: [true, false, null]
    })

    const badErrors: ParseError[] = []
    const badTree = parseTree('{"a": , "b": [1, 2', badErrors)
    expect(badErrors.length).toBeGreaterThan(0)
    expect(badTree?.type).toBe('object')
    expect(findNodeAtLocation(badTree, ['b', 1])?.value).toBe(2)
    expect(getNodeValue(badTree!)).toEqual({ b: [1, 2] })
  })

  it('supports visit suppression, format, modify, and applyEdits', () => {
    const seen: string[] = []
    visit('{"skip":{"hidden":1},"keep":2}', {
      onObjectProperty: (prop) => {
        seen.push(prop)
      },
      onObjectBegin: (_o, _l, _sl, _sc, pathSupplier) => {
        if (pathSupplier().at(-1) === 'skip') {
          return false
        }
        return undefined
      }
    })
    expect(seen).toEqual(['skip', 'keep'])

    const source = '{"a":1,"b":[1,2]}'
    const formatted = applyEdits(
      source,
      format(source, undefined, { insertSpaces: true, tabSize: 2 })
    )
    expect(formatted).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}')

    const updated = applyEdits(
      formatted,
      modify(formatted, ['b', -1], 3, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
    )
    expect(parse(updated)).toEqual({ a: 1, b: [1, 2, 3] })
    expect(() =>
      applyEdits('abc', [
        { offset: 0, length: 2, content: 'x' },
        { offset: 1, length: 2, content: 'y' }
      ])
    ).toThrow('Overlapping edit')
    expect(() => applyEdits('abc', [{ offset: -1, length: 1, content: 'x' }])).toThrow(
      'Overlapping edit'
    )
    expect(
      applyEdits('abc', [
        { offset: 1, length: 0, content: 'X' },
        { offset: 1, length: 0, content: 'Y' }
      ])
    ).toBe('aXYbc')
  })

  it('normalizes non-integer tabSize, clamps negative format ranges, and fixes array-tail deletion', () => {
    expect(
      applyEdits('{"a":1}', format('{"a":1}', undefined, { insertSpaces: true, tabSize: 2.5 }))
    ).toBe('{\n  "a": 1\n}')
    expect(
      applyEdits('{"a":1}', format('{"a":1}', undefined, { insertSpaces: true, tabSize: Infinity }))
    ).toBe('{\n    "a": 1\n}')
    expect(
      applyEdits(
        '{\n  "a": 1\n}',
        format('{\n  "a": 1\n}', { offset: -2, length: 100 }, { insertSpaces: true, tabSize: 2 })
      )
    ).toBe('{\n  "a": 1\n}')

    expect(applyEdits('[1, 2]', modify('[1, 2]', [1], undefined, {}))).toBe('[1]')
    expect(
      applyEdits(
        '[1, "abc"]',
        modify('[1, "abc"]', [1], undefined, {
          formattingOptions: { insertSpaces: true, tabSize: 2 }
        })
      )
    ).toBe('[\n  1\n]')
    expect(() =>
      modify('[]', [-1], undefined, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
    ).toThrow('Can not remove Array index -1')
    expect(() => modify('{}', ['fn'], () => {}, {})).toThrow('Value cannot be serialized to JSON')

    expect(stripComments('//a\n/*b*/', '$&')).toBe('$&$&$&\n$&$&$&$&$&')
    const thisValues: unknown[] = []
    visit('{"a":[1]}', {
      onObjectBegin() {
        thisValues.push(this)
      },
      onObjectEnd() {
        thisValues.push(this)
      },
      onArrayBegin() {
        thisValues.push(this)
      },
      onArrayEnd() {
        thisValues.push(this)
      }
    })
    expect(thisValues).toEqual([undefined, undefined, undefined, undefined])
  })
})

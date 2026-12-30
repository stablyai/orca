import { describe, expect, it } from 'vitest'
import { createJsonTokenReader } from './json-token-reader'
import { FlexJsonAssembler, JsonAssembler, arrayRule, objectRule } from './streaming-json-assembler'
import { createStreamingJsonParser, type JsonToken } from './streaming-json-parser'

function parseWithStep(text: string, step: number): unknown {
  const assembler = new JsonAssembler()
  const reader = createJsonTokenReader((token) => assembler.consume(token))
  for (let offset = 0; offset < text.length; offset += step) {
    reader.write(text.slice(offset, offset + step))
  }
  reader.end()
  return assembler.current
}

describe('streaming-json-parser', () => {
  it('reconstructs escapes, surrogate pairs, numbers, and BOM identically across arbitrary chunk splits', () => {
    const input =
      '\ufeff{"k\\u0065y":"a\\nb\\tc\\r\\b\\f\\"\\\\\\/\\u0041😀\\ud83d\\ude00\\ud800","nums":[0,-0,42,-42,0.125,-1.5e+2,3E-4],"flags":[true,false,null,{}]}'
    const expected = JSON.parse(input.slice(1))
    for (const step of [1, 2, 3, 7, 19, 1024]) {
      expect(parseWithStep(input, step)).toEqual(expected)
    }
  })

  it('prevents prototype pollution for __proto__ keys in both JsonAssembler and FlexJsonAssembler', () => {
    const input = '{"__proto__":{"polluted":true},"ok":1}'
    const plain = parseWithStep(input, 3)
    expect(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted')).toBeUndefined()
    expect(plain !== null && typeof plain === 'object').toBe(true)
    if (plain !== null && typeof plain === 'object') {
      expect(Object.hasOwn(plain, '__proto__')).toBe(true)
      expect('ok' in plain ? plain.ok : undefined).toBe(1)
    }

    const flex = new FlexJsonAssembler<Record<string, unknown>>()
    const reader = createJsonTokenReader((token) => flex.consume(token))
    reader.write(input)
    reader.end()
    expect(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted')).toBeUndefined()
    expect(flex.current !== null && typeof flex.current === 'object').toBe(true)
    if (flex.current !== null && typeof flex.current === 'object') {
      expect(Object.hasOwn(flex.current, '__proto__')).toBe(true)
    }
  })

  it('holds trailing high surrogates across streamed stringChunk boundaries', () => {
    const parser = createStreamingJsonParser({ packValues: false })
    const chunks: string[] = []
    const onToken = (token: JsonToken): void => {
      if (token.name === 'stringChunk') {
        chunks.push(token.value)
      }
    }
    parser.write('"hi\\ud83d', onToken)
    parser.write('\\ude00!"', onToken)
    parser.end(onToken)
    expect(chunks).toEqual(['hi', '😀!'])
  })

  it('rejects RFC 8259 grammar violations and depth limits even inside discarded scalars', () => {
    const invalid = [
      '',
      '   ',
      '\ufeff',
      '\ufeff\ufeff{}',
      ' \ufeff{}',
      '01',
      '-01',
      '1.',
      '1e+',
      'true1',
      'false_',
      'nullify',
      '{"a":1,}',
      '[1,]',
      '{"a":1} {}',
      '"raw\x00ctrl"',
      '"bad\\x20"',
      '"bad\\u123g"'
    ]
    for (const input of invalid) {
      expect(() => parseWithStep(input, 2)).toThrow(SyntaxError)
    }

    const deep = '['.repeat(1025) + ']'.repeat(1025)
    expect(() => {
      const parser = createStreamingJsonParser()
      parser.write(deep, () => {})
      parser.end(() => {})
    }).toThrow(RangeError)

    expect(() => {
      const reader = createJsonTokenReader(
        () => {},
        64,
        () => false
      )
      reader.write('{"drop":"bad\\x20"}')
      reader.end()
    }).toThrow(SyntaxError)

    expect(() => {
      const reader = createJsonTokenReader(
        () => {},
        64,
        () => false
      )
      reader.write('{"drop":01}')
      reader.end()
    }).toThrow(SyntaxError)
  })

  it('supports FlexJsonAssembler objectRule/arrayRule folding with live retainScalar filtering', () => {
    const items: unknown[] = []
    const record: Record<string, unknown> = Object.create(null)
    let inItems = false
    const assembler = new FlexJsonAssembler({
      maxDepth: Infinity,
      objectRules: [
        objectRule<Record<string, unknown>>({
          filter: (path) => path.length === 0,
          create: () => record,
          add: (target, key, value) => {
            if (key === 'keep') {
              target[key] = value
            }
          }
        }),
        { filter: (path) => path[0] !== 'items', create: () => null, add: () => {} }
      ],
      arrayRules: [
        arrayRule<null>({
          filter: (path) => path.length === 1 && path[0] === 'items',
          create: () => {
            inItems = true
            return null
          },
          add: (_target, value) => items.push(value),
          finalize: () => {
            inItems = false
            return 'folded'
          }
        }),
        { filter: (path) => path[0] !== 'items', create: () => null, add: () => {} }
      ]
    })
    const reader = createJsonTokenReader(
      (token) => assembler.consume(token),
      7,
      () => {
        const key = assembler.isArray ? assembler.arrayIndex + 1 : assembler.key
        const root = assembler.path.length > 0 ? assembler.path[0] : key
        return root === 'keep' || (inItems && root === 'items')
      },
      Infinity
    )
    reader.write(`{"drop":"${'x'.repeat(200)}","keep":"ok","items":[{"id":1},{"id":2}]}`)
    reader.end()
    expect(record).toEqual({ keep: 'ok' })
    expect(items).toEqual([{ id: 1 }, { id: 2 }])
  })

  it('propagates retainScalar errors without wrapping as SyntaxError and suppresses discarded numberChunks', () => {
    const reader = createJsonTokenReader(
      () => {},
      64,
      () => {
        throw new TypeError('retain failed')
      }
    )
    expect(() => reader.write('{"a":"b"}')).toThrow(TypeError)

    const tokens: JsonToken[] = []
    const parser = createStreamingJsonParser({
      shouldRetainScalar: () => false
    })
    parser.write('[123', (t) => tokens.push(t))
    parser.write('45.67e+2,"hello"]', (t) => tokens.push(t))
    parser.end((t) => tokens.push(t))
    expect(tokens.some((t) => t.name === 'numberChunk' || t.name === 'stringChunk')).toBe(false)
    expect(tokens.filter((t) => t.name === 'numberValue')).toEqual([
      { name: 'numberValue', value: '0' }
    ])
  })

  it('enforces maxPackedLength on retained scalars while exempting discarded scalars and tracks array element paths', () => {
    expect(() => {
      const parser = createStreamingJsonParser({ maxPackedLength: 4, streamValues: false })
      parser.write('{"abcde":1}', () => {})
      parser.end(() => {})
    }).toThrow(RangeError)

    expect(() => {
      const parser = createStreamingJsonParser({ maxPackedLength: 4, streamValues: false })
      parser.write('12345', () => {})
      parser.end(() => {})
    }).toThrow(RangeError)

    const discardedOk = createStreamingJsonParser({
      maxPackedLength: 4,
      streamValues: false,
      shouldRetainScalar: () => false
    })
    discardedOk.write(`{"k":"${'x'.repeat(32)}","n":1234567890}`, () => {})
    discardedOk.end(() => {})

    // Multi-chunk root number transitions and trailing whitespace before EOF.
    expect(parseWithStep('-0.5e+2  ', 1)).toBe(-50)
    expect(parseWithStep('123  ', 2)).toBe(123)

    // Multi-element array paths advance sequentially without resetting arrayIndex or leaking numeric key.
    const seenPaths: (readonly (string | number)[])[] = []
    const flex = new FlexJsonAssembler({
      objectRules: [
        objectRule({
          filter: (path) => {
            if (path.length === 2 && path[0] === 'a') {
              seenPaths.push([...path])
            }
            return false
          },
          create: () => ({}),
          add: () => {}
        })
      ]
    })
    const reader = createJsonTokenReader((token) => flex.consume(token))
    reader.write('{"a":[{"x":1},{"y":2},[10,20],"s"]}')
    reader.end()
    expect(seenPaths).toEqual([
      ['a', 0],
      ['a', 1]
    ])
    expect(flex.key).toBeNull()
  })
})

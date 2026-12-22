import { describe, expect, it } from 'vitest'
import {
  decodeTspBase64,
  encodeTspToProgram,
  parseXtermTspApc,
  splitTspPayload,
  TSP_MAX_MESSAGE_BYTES,
  TspChunkAssembler,
  utf8ByteLength,
  type TspRawMessage
} from './tsp-apc-codec'

function raw(payload: string): TspRawMessage {
  const message = parseXtermTspApc(`sp;${payload}`)
  if (!message) {
    throw new Error(`not a TSP payload: ${payload}`)
  }
  return message
}

describe('parseXtermTspApc', () => {
  it('ignores APCs that are not TSP', () => {
    expect(parseXtermTspApc('Gf=100;AAAA')).toBeNull()
    expect(parseXtermTspApc('sp')).toBeNull()
  })

  it('reads verb, params and a JSON body', () => {
    expect(raw('f;c=k7;m=1;{"sf":"s1"}')).toEqual({
      verb: 'f',
      params: { c: 'k7', m: '1' },
      body: '{"sf":"s1"}'
    })
  })

  it('treats a key=value segment as a param only when another `;` follows', () => {
    expect(raw('b;mime=image/png;QUJD')).toEqual({
      verb: 'b',
      params: { mime: 'image/png' },
      body: 'QUJD'
    })
    expect(raw('f;a=b')).toEqual({ verb: 'f', params: {}, body: 'a=b' })
  })

  it('stops params at the first segment that is not key=value, keeping `;` inside the body', () => {
    expect(raw('q;{"q":"hello"};x=1;')).toEqual({
      verb: 'q',
      params: {},
      body: '{"q":"hello"};x=1;'
    })
    expect(raw('f;bad key=1;{}').body).toBe('bad key=1;{}')
  })

  it('accepts a bare verb with no body', () => {
    expect(splitTspPayload('t')).toEqual({ verb: 't', params: {}, body: '' })
  })
})

describe('TspChunkAssembler', () => {
  it('passes unchunked messages through', () => {
    const assembler = new TspChunkAssembler()
    expect(assembler.feed(raw('q;{}'))).toEqual({ message: raw('q;{}'), errors: [] })
  })

  it('joins chunks and keeps only the first chunk\u2019s own params', () => {
    const assembler = new TspChunkAssembler()
    expect(assembler.feed(raw('b;mime=image/png;c=k7;m=1;QUJD')).message).toBeNull()
    expect(assembler.feed(raw('b;c=k7;m=1;REVG')).message).toBeNull()
    expect(assembler.feed(raw('b;c=k7;R0hJ'))).toEqual({
      message: { verb: 'b', params: { mime: 'image/png' }, body: 'QUJDREVGR0hJ' },
      errors: []
    })
  })

  it('drops a partial message another message interrupts, then handles the newcomer', () => {
    const assembler = new TspChunkAssembler()
    assembler.feed(raw('f;c=k7;m=1;{"sf":'))
    expect(assembler.feed(raw('q;{"q":"blobs"}'))).toEqual({
      message: raw('q;{"q":"blobs"}'),
      errors: ['chunked f message c=k7 dropped: interrupted']
    })
    // The orphaned tail now starts a fresh message and completes alone.
    expect(assembler.feed(raw('f;c=k7;"s1"}')).message?.body).toBe('"s1"}')
  })

  it('reports a chunk with another id as an interruption and starts the new message', () => {
    const assembler = new TspChunkAssembler()
    assembler.feed(raw('f;c=a;m=1;one'))
    const result = assembler.feed(raw('f;c=b;m=1;two'))
    expect(result.errors).toEqual(['chunked f message c=a dropped: interrupted'])
    expect(assembler.feed(raw('f;c=b;three')).message?.body).toBe('twothree')
  })

  it('drops an oversized message and swallows its remaining chunks', () => {
    const assembler = new TspChunkAssembler()
    const big = 'A'.repeat(TSP_MAX_MESSAGE_BYTES)
    expect(assembler.feed(raw(`b;c=z;m=1;${big}`)).errors).toEqual([])
    expect(assembler.feed(raw('b;c=z;m=1;AAAA')).errors).toEqual([
      `chunked b message c=z dropped: over ${TSP_MAX_MESSAGE_BYTES} bytes`
    ])
    expect(assembler.feed(raw('b;c=z;m=1;AAAA'))).toEqual({ message: null, errors: [] })
    expect(assembler.feed(raw('b;c=z;AAAA'))).toEqual({ message: null, errors: [] })
    expect(assembler.feed(raw('q;{}')).message?.verb).toBe('q')
  })

  it('treats another verb with the same id as an interruption, handled on its own', () => {
    const assembler = new TspChunkAssembler()
    assembler.feed(raw('f;c=k7;m=1;{"sf":'))
    expect(assembler.feed(raw('q;c=k7;{"q":"hello","v":[1]}'))).toEqual({
      message: { verb: 'q', params: {}, body: '{"q":"hello","v":[1]}' },
      errors: ['chunked f message c=k7 dropped: interrupted']
    })
  })

  it('does not swallow another verb that reuses the id of a dropped oversized message', () => {
    const assembler = new TspChunkAssembler()
    assembler.feed(raw(`b;c=z;m=1;${'A'.repeat(TSP_MAX_MESSAGE_BYTES)}`))
    assembler.feed(raw('b;c=z;m=1;AAAA'))
    expect(assembler.feed(raw('q;c=z;{}')).message).toEqual({ verb: 'q', params: {}, body: '{}' })
  })

  it('joins any number of empty and tiny chunks into the whole body', () => {
    const assembler = new TspChunkAssembler()
    for (let i = 0; i < 10_000; i++) {
      expect(assembler.feed(raw(`f;c=k;m=1;${i % 2 === 0 ? '' : 'x'}`)).message).toBeNull()
    }
    expect(assembler.feed(raw('f;c=k;y')).message?.body).toBe(`${'x'.repeat(5_000)}y`)
  })

  it('forgets partial messages on clear without an error', () => {
    const assembler = new TspChunkAssembler()
    assembler.feed(raw('f;c=k7;m=1;{'))
    assembler.clear()
    expect(assembler.feed(raw('q;{}')).errors).toEqual([])
  })
})

describe('utf8ByteLength', () => {
  it('counts UTF-8 bytes, pairs as four', () => {
    expect(utf8ByteLength('aé€😀')).toBe(1 + 2 + 3 + 4)
    expect(utf8ByteLength('\ud800')).toBe(3)
  })
})

describe('decodeTspBase64', () => {
  it('decodes standard base64 and rejects anything else', () => {
    expect(decodeTspBase64('QUJD')).toEqual(new Uint8Array([65, 66, 67]))
    expect(decodeTspBase64('')).toEqual(new Uint8Array())
    expect(decodeTspBase64('QUJ')).toBeNull()
    expect(decodeTspBase64('QU J')).toBeNull()
    expect(decodeTspBase64('-_8=')).toBeNull()
  })
})

describe('encodeTspToProgram', () => {
  it('frames replies and events as APC by default', () => {
    expect(encodeTspToProgram('e', { ev: 'ack', sf: 's1', s: 3 }, 'apc')).toBe(
      '\x1b_tsp;e;{"ev":"ack","sf":"s1","s":3}\x1b\\'
    )
  })

  it('uses OSC 877 for ConPTY and escapes C1 controls inside the JSON', () => {
    const encoded = encodeTspToProgram('r', { r: 'x', t: 'a\u009cb\u0085' }, 'osc877')
    expect(encoded).toBe('\x1b]877;tsp;r;{"r":"x","t":"a\\u009cb\\u0085"}\x1b\\')
    expect(/[\u0080-\u009f]/.test(encoded)).toBe(false)
    expect(JSON.parse(encoded.slice('\x1b]877;tsp;r;'.length, -2))).toEqual({
      r: 'x',
      t: 'a\u009cb\u0085'
    })
  })

  it('never lets a string close the sequence early', () => {
    const encoded = encodeTspToProgram('e', { ev: 'send', text: 'x\x1b\\y\x07' }, 'apc')
    expect(encoded.indexOf('\x1b')).toBe(0)
    expect(encoded.lastIndexOf('\x1b')).toBe(encoded.length - 2)
  })
})

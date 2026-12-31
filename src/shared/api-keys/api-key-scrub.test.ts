import { describe, expect, it } from 'vitest'
import { ApiKeyStreamScrubber, scrubApiKeyText } from './api-key-scrub'

const KEY = 'sk-live-0123456789abcdef'

describe('scrubApiKeyText', () => {
  it('replaces every copy, URL-encoded and form-encoded forms too', () => {
    const odd = 'a b+c/d=e'
    const text = `${KEY} x ${encodeURIComponent(odd)} y ${new URLSearchParams({ k: odd }).toString()}`
    expect(scrubApiKeyText(text, [KEY, odd])).toBe('[redacted] x [redacted] y k=[redacted]')
  })

  it('replaces a copy escaped in a JSON string, with or without its slashes escaped', () => {
    const odd = 'zq/odd"key\\1188'
    const json = JSON.stringify(odd).slice(1, -1)
    const text = `{"a":"${json}","b":"${json.replaceAll('/', '\\/')}"}`
    expect(scrubApiKeyText(text, [odd])).toBe('{"a":"[redacted]","b":"[redacted]"}')
  })

  it('replaces overlapping copies of one key as one, leaving no part of the second', () => {
    const key = 'abcdefgh!abcdefgh'
    expect(scrubApiKeyText('pre abcdefgh!abcdefgh%21abcdefgh post', [key])).toBe(
      'pre [redacted] post'
    )
  })

  it('replaces a key that overlaps itself as one', () => {
    expect(scrubApiKeyText('x A123456A123456A y', ['A123456A'])).toBe('x [redacted] y')
  })

  it('replaces a URL-encoded copy whose escapes are lower or mixed case', () => {
    expect(scrubApiKeyText('a abc%2fdef%2bghi b abc%2Fdef%2bghi c', ['abc/def+ghi'])).toBe(
      'a [redacted] b [redacted] c'
    )
  })

  it('ignores empty values', () => {
    expect(scrubApiKeyText('abc', [''])).toBe('abc')
  })
})

describe('ApiKeyStreamScrubber', () => {
  it('catches a key split across chunks at every point', () => {
    const text = `before ${KEY} after ${KEY}`
    for (let cut = 0; cut <= text.length; cut += 1) {
      const scrubber = new ApiKeyStreamScrubber([KEY])
      const out = Buffer.concat([
        scrubber.push(Buffer.from(text.slice(0, cut))),
        scrubber.push(Buffer.from(text.slice(cut))),
        scrubber.finish()
      ]).toString()
      expect(out).toBe('before [redacted] after [redacted]')
    }
  })

  it('catches a copy with lower-case escapes split across chunks at every point', () => {
    const text = 'got abc%2fdef%2bghi end'
    for (let cut = 0; cut <= text.length; cut += 1) {
      const scrubber = new ApiKeyStreamScrubber(['abc/def+ghi'])
      const out = Buffer.concat([
        scrubber.push(Buffer.from(text.slice(0, cut))),
        scrubber.push(Buffer.from(text.slice(cut))),
        scrubber.finish()
      ]).toString()
      expect(out).toBe('got [redacted] end')
    }
  })

  it('catches a key arriving one byte at a time', () => {
    const scrubber = new ApiKeyStreamScrubber([KEY])
    const parts = [...Buffer.from(`>${KEY}<`)].map((byte) => scrubber.push(Buffer.from([byte])))
    expect(Buffer.concat([...parts, scrubber.finish()]).toString()).toBe('>[redacted]<')
  })

  it('replaces overlapping copies as one however the stream is cut', () => {
    const key = 'abcdefgh!abcdefgh'
    const text = 'pre abcdefgh!abcdefgh%21abcdefgh mid abcdefgh%21abcdefgh!abcdefgh post'
    for (let cut = 0; cut <= text.length; cut += 1) {
      const scrubber = new ApiKeyStreamScrubber([key])
      const out = Buffer.concat([
        scrubber.push(Buffer.from(text.slice(0, cut))),
        scrubber.push(Buffer.from(text.slice(cut))),
        scrubber.finish()
      ]).toString()
      expect(out).toBe('pre [redacted] mid [redacted] post')
    }
    const scrubber = new ApiKeyStreamScrubber([key])
    const parts = [...Buffer.from(text)].map((byte) => scrubber.push(Buffer.from([byte])))
    expect(Buffer.concat([...parts, scrubber.finish()]).toString()).toBe(
      'pre [redacted] mid [redacted] post'
    )
  })

  it('replaces a key that overlaps itself as one however the stream is cut', () => {
    const text = 'x A123456A123456A y A123456A123456A123456A z'
    for (let cut = 0; cut <= text.length; cut += 1) {
      const scrubber = new ApiKeyStreamScrubber(['A123456A'])
      const out = Buffer.concat([
        scrubber.push(Buffer.from(text.slice(0, cut))),
        scrubber.push(Buffer.from(text.slice(cut))),
        scrubber.finish()
      ]).toString()
      expect(out).toBe('x [redacted] y [redacted] z')
    }
  })

  it('passes text without a key through unchanged', () => {
    const scrubber = new ApiKeyStreamScrubber([KEY])
    const out = Buffer.concat([
      scrubber.push(Buffer.from('hello ')),
      scrubber.push(Buffer.from('world')),
      scrubber.finish()
    ])
    expect(out.toString()).toBe('hello world')
  })
})

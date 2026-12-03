import { describe, expect, it } from 'vitest'
import { ApiKeyStreamScrubber, scrubApiKeyText } from './api-key-scrub'

const KEY = 'sk-live-0123456789abcdef'

describe('scrubApiKeyText', () => {
  it('replaces every copy, URL-encoded and form-encoded forms too', () => {
    const odd = 'a b+c/d=e'
    const text = `${KEY} x ${encodeURIComponent(odd)} y ${new URLSearchParams({ k: odd }).toString()}`
    expect(scrubApiKeyText(text, [KEY, odd])).toBe('[redacted] x [redacted] y k=[redacted]')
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

  it('catches a key arriving one byte at a time', () => {
    const scrubber = new ApiKeyStreamScrubber([KEY])
    const parts = [...Buffer.from(`>${KEY}<`)].map((byte) => scrubber.push(Buffer.from([byte])))
    expect(Buffer.concat([...parts, scrubber.finish()]).toString()).toBe('>[redacted]<')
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

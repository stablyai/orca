import { describe, expect, it } from 'vitest'
import {
  encodeWellFormedURI,
  encodeWellFormedURIComponent,
  replaceLoneSurrogates
} from './well-formed-uri-component'

describe('well-formed-uri-component', () => {
  it('leaves valid surrogate pairs and multi-code-point emoji untouched', () => {
    const emojiPath = '/Users/me/Code Projects/ 🟢 👨‍👩‍👧‍👦 HQ/file.ts'
    expect(replaceLoneSurrogates(emojiPath)).toBe(emojiPath)
    expect(encodeWellFormedURIComponent(emojiPath)).toBe(encodeURIComponent(emojiPath))
    expect(encodeWellFormedURI(`https://example.com${emojiPath}`)).toBe(
      encodeURI(`https://example.com${emojiPath}`)
    )
  })

  it('replaces lone high and low surrogates at start, middle, and end without throwing', () => {
    const cases = [
      { input: '\uD83Dtail', expectedText: '\uFFFDtail' },
      { input: '\uDFE2tail', expectedText: '\uFFFDtail' },
      { input: 'head\uD83Dtail', expectedText: 'head\uFFFDtail' },
      { input: 'head\uDFE2tail', expectedText: 'head\uFFFDtail' },
      { input: 'head\uD83D', expectedText: 'head\uFFFD' },
      { input: 'head\uDFE2', expectedText: 'head\uFFFD' },
      { input: '\uDFE2\uD83D', expectedText: '\uFFFD\uFFFD' },
      { input: '🟢\uD83D🟢\uDFE2', expectedText: '🟢\uFFFD🟢\uFFFD' }
    ]
    for (const { input, expectedText } of cases) {
      expect(replaceLoneSurrogates(input)).toBe(expectedText)
      expect(encodeWellFormedURIComponent(input)).toBe(encodeURIComponent(expectedText))
      expect(encodeWellFormedURI(`https://example.com/${input}`)).toBe(
        encodeURI(`https://example.com/${expectedText}`)
      )
    }
  })

  it('rethrows non-URIError failures such as Symbol coercion TypeError', () => {
    const callRaw = (fn: (value: string) => string, value: unknown): string =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: testing runtime JS TypeError when a Symbol reaches string URI encoders.
      fn(value as string)
    expect(() => callRaw(encodeWellFormedURIComponent, Symbol('x'))).toThrow(TypeError)
    expect(() => callRaw(encodeWellFormedURI, Symbol('x'))).toThrow(TypeError)
  })
})

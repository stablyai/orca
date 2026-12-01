import { describe, expect, it } from 'vitest'
import {
  findProseUrlEnd,
  isProseUrlTerminator,
  splitAtProseUrlTerminators
} from './prose-url-boundary'

describe('prose-url-boundary', () => {
  it('splits ASCII closing delimiters followed immediately by non-ASCII prose', () => {
    expect(
      splitAtProseUrlTerminators(
        '총계 탭 시안(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE)대로 구현할까요?'
      )
    ).toEqual([
      '총계 탭 시안(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE',
      ')',
      '대로 구현할까요?'
    ])

    expect(splitAtProseUrlTerminators('(https://example.com/a))대로')).toEqual([
      '(https://example.com/a)',
      ')',
      '대로'
    ])

    expect(splitAtProseUrlTerminators('(https://en.wikipedia.org/wiki/Foo_(bar))대로')).toEqual([
      '(https://en.wikipedia.org/wiki/Foo_(bar)',
      ')',
      '대로'
    ])

    expect(splitAtProseUrlTerminators('"https://b.com"的')).toEqual(['"https://b.com', '"', '的'])
  })

  it('keeps a closing IPv6 bracket and lets existing terminators split after a closer', () => {
    expect(findProseUrlEnd('http://[::1]대로')).toBe(-1)
    expect(splitAtProseUrlTerminators('http://[::1]。next')).toEqual(['http://[::1]', '。', 'next'])
    expect(splitAtProseUrlTerminators('(https://example.com/a)。')).toEqual([
      '(https://example.com/a)',
      '。',
      ''
    ])
  })

  it('finds URL end at ASCII closing delimiters before non-ASCII suffixes', () => {
    const urlWithKoreanSuffix = 'https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE)대로'
    expect(findProseUrlEnd(urlWithKoreanSuffix)).toBe(urlWithKoreanSuffix.indexOf(')'))
  })

  it('keeps non-ASCII URL paths, queries, and balanced ASCII parentheses intact', () => {
    for (const url of [
      'https://ko.wikipedia.org/wiki/파이썬',
      'https://example.com/search?q=한글',
      'https://ja.wikipedia.org/wiki/ジョン・スミス',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'https://example.com/a(b)c'
    ]) {
      expect(findProseUrlEnd(url)).toBe(-1)
      expect(splitAtProseUrlTerminators(url)).toEqual([url])
    }
  })

  it('keeps a closing paren that balances one inside the url before non-ASCII text', () => {
    expect(findProseUrlEnd('https://example.com/Foo_(bar)・baz')).toBe(-1)
    expect(findProseUrlEnd('https://ja.wikipedia.org/wiki/X_(曖昧さ回避)の')).toBe(-1)
    expect(findProseUrlEnd('https://example.com/a)/(bar)の')).toBe(-1)
    expect(findProseUrlEnd('https://example.com/(https://b.com/x)の')).toBe(-1)
    expect(splitAtProseUrlTerminators('https://example.com/Foo_(bar)대로')).toEqual([
      'https://example.com/Foo_(bar)대로'
    ])
    expect(splitAtProseUrlTerminators('시안(https://example.com/Foo_(bar))대로')).toEqual([
      '시안(https://example.com/Foo_(bar)',
      ')',
      '대로'
    ])
  })

  it('does not treat standalone ASCII closing delimiters as prose terminators', () => {
    expect(isProseUrlTerminator(')')).toBe(false)
    expect(isProseUrlTerminator(']')).toBe(false)
    expect(isProseUrlTerminator('"')).toBe(false)
    expect(isProseUrlTerminator('）')).toBe(true)
    expect(isProseUrlTerminator('。')).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import { extractTerminalHttpLinks, TERMINAL_HTTP_URL_REGEX } from './terminal-http-url-extraction'

const CASES: [line: string, url: string][] = [
  [
    'https://en.wikipedia.org/wiki/Rust_(programming_language) is',
    'https://en.wikipedia.org/wiki/Rust_(programming_language)'
  ],
  ['see https://example.com/Foo_(bar).', 'https://example.com/Foo_(bar)'],
  ['https://example.com/a_(b)_c?q=(d)#e', 'https://example.com/a_(b)_c?q=(d)#e'],
  ['http://[::1]:3000/a_(b)', 'http://[::1]:3000/a_(b)'],
  ['[a](https://example.com/Foo_(bar))', 'https://example.com/Foo_(bar)'],
  ['https://example.com(note)', 'https://example.com'],
  ['https://example.com/a(b c)', 'https://example.com/a'],
  ['https://x.com/a]b', 'https://x.com/a]b'],
  ['https://x.com/a_(b)]', 'https://x.com/a_(b)'],
  ['see http://x.com/a!', 'http://x.com/a'],
  ['http://localhost:4200/#!/projects/42', 'http://localhost:4200/#!/projects/42'],
  ['https://example.com/a!b', 'https://example.com/a!b'],
  ['See http://localhost:4200/#!/projects/42!', 'http://localhost:4200/#!/projects/42'],
  ['http://[::1]:4200#!/projects/42.', 'http://[::1]:4200#!/projects/42'],
  ['https://example.com/a_(b!)', 'https://example.com/a_(b!)'],
  ['**Done: https://x.com/pr/1!**', 'https://x.com/pr/1'],
  ['see https://x.com!Next', 'https://x.com'],
  ['see https://example.com; next', 'https://example.com'],
  ['curl https://example.com/a; echo done', 'https://example.com/a'],
  ['export URL=https://example.com/a; curl $URL', 'https://example.com/a'],
  ['https://example.com/a;b', 'https://example.com/a;b'],
  ['راجع https://example.com/a، ثم', 'https://example.com/a'],
  ['هل جربت https://example.com/a؟', 'https://example.com/a'],
  ['https://ar.wikipedia.org/wiki/الرياض،_نجد', 'https://ar.wikipedia.org/wiki/الرياض،_نجد'],
  ['https://example.com/search?q=中文 x', 'https://example.com/search?q=中文'],
  ['[C言語](https://ja.wikipedia.org/wiki/C言語)', 'https://ja.wikipedia.org/wiki/C言語'],
  ['<https://ja.wikipedia.org/wiki/C言語>を参照', 'https://ja.wikipedia.org/wiki/C言語'],
  ['"url": "https://ja.wikipedia.org/wiki/C言語"', 'https://ja.wikipedia.org/wiki/C言語'],
  ['"https://ja.wikipedia.org/wiki/C言語."', 'https://ja.wikipedia.org/wiki/C言語'],
  ['[C](https://ja.wikipedia.org/wiki/C言語 "t")', 'https://ja.wikipedia.org/wiki/C言語'],
  [
    String.raw`{\"url\":\"https://ja.wikipedia.org/wiki/C言語\"}`,
    'https://ja.wikipedia.org/wiki/C言語'
  ],
  ['<loc>https://ja.wikipedia.org/wiki/C言語</loc>', 'https://ja.wikipedia.org/wiki/C言語']
]

describe('terminal http url parentheses', () => {
  it.each(CASES)('finds the url in %s', (line, url) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual([url])
    expect(TERMINAL_HTTP_URL_REGEX.exec(line)?.[0]).toBe(url)
  })

  it.each([
    ['_https://example.com/a_', ['https://example.com/a']],
    ['(__https://example.com/a_b__).', ['https://example.com/a_b']],
    ['_https://example.com/a_b', ['https://example.com/a_b']],
    ['snake_https://example.com/a', []],
    ['snake__https://example.com/a__', []]
  ])('reads underscores around a url as emphasis, not as a word, in %s', (line, urls) => {
    expect(extractTerminalHttpLinks(line).map((link) => link.url)).toEqual(urls)
  })

  it('replaces the dropped web-links addon link of an emphasized url that ends in an Arabic mark', () => {
    expect(extractTerminalHttpLinks('_https://a.com/foo،_')).toEqual([
      { url: 'https://a.com/foo', startIndex: 1, endIndex: 18, addonLinkDropped: true }
    ])
  })

  it('drops a URL that continues past the limit', () => {
    const prefix = 'https://example.com/'
    const url = prefix + 'a'.repeat(2048 - prefix.length)
    const nextUrl = 'https://example.com/next'
    for (const suffix of ['a.', '.more', '..more', '!!more', `${'.'.repeat(4096)}a`]) {
      expect(
        extractTerminalHttpLinks(`${url}${suffix} ${nextUrl}`).map((link) => link.url)
      ).toEqual([nextUrl])
    }
  })

  it('ends a url at glued CJK prose but keeps a CJK path', () => {
    const line =
      '打开http://localhost:5173/dashboard页面和https://zh.wikipedia.org/wiki/中文 https://a.com/路径/b https://a.com/x에서?.'
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual([
      'http://localhost:5173/dashboard',
      'https://zh.wikipedia.org/wiki/中文',
      'https://a.com/路径/b',
      'https://a.com/x'
    ])
  })
})

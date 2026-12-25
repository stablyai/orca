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
  ['https://example.com/search?q=中文 x', 'https://example.com/search?q=中文']
]

const SEVERAL_URL_CASES: [line: string, urls: string[]][] = [
  ['[https://x.com/a](https://x.com/a)', ['https://x.com/a', 'https://x.com/a']],
  ['[https://x.com/a](https://x.com/b)', ['https://x.com/a', 'https://x.com/b']],
  [
    'ORIGINS=http://localhost:3000,http://localhost:5173',
    ['http://localhost:3000', 'http://localhost:5173']
  ],
  ['http://[::1]:3000;https://x.com,', ['http://[::1]:3000', 'https://x.com']],
  ['https://x.com?u=a,https://y.com', ['https://x.com?u=a,https://y.com']]
]

describe('terminal http url parentheses', () => {
  it.each(CASES)('finds the url in %s', (line, url) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual([url])
    expect(TERMINAL_HTTP_URL_REGEX.exec(line)?.[0]).toBe(url)
  })

  it.each(SEVERAL_URL_CASES)('finds each url in %s', (line, urls) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual(urls)
    const globalRegex = new RegExp(TERMINAL_HTTP_URL_REGEX.source, 'giu')
    expect(Array.from(line.matchAll(globalRegex), (match) => match[0])).toEqual(urls)
  })

  it.each([
    [2040, '!!!!!!!!!!'],
    [2048, '. next'],
    [2048, '!! next'],
    [2048, '..']
  ])('keeps a %i-char URL whose trailing punctuation crosses the limit', (length, suffix) => {
    const prefix = 'https://example.com/'
    const url = prefix + 'a'.repeat(length - prefix.length)
    expect(extractTerminalHttpLinks(`${url}${suffix}`).map((link) => link.url)).toEqual([url])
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

  it.each(['const prefix = "https://" + host', 'https://. ', 'https://? x', 'https://[ '])(
    'matches no bare scheme in %s',
    (line) => {
      expect(TERMINAL_HTTP_URL_REGEX.exec(line)).toBeNull()
    }
  )
})

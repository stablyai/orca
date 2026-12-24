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
  ['https://example.com/a;b', 'https://example.com/a;b']
]

const MARKDOWN_LINK_CASES: [line: string, urls: string[]][] = [
  ['[https://x.com/a](https://x.com/a)', ['https://x.com/a', 'https://x.com/a']],
  ['[https://x.com/a](https://x.com/b)', ['https://x.com/a', 'https://x.com/b']]
]

describe('terminal http url glued CJK prose', () => {
  it.each([
    ['打开http://localhost:5173/dashboard页面', ['http://localhost:5173/dashboard']],
    ['見https://a.com/x和https://b.com/y說明', ['https://a.com/x', 'https://b.com/y']],
    ['https://ja.wikipedia.org/wiki/ジョン・スミス', ['https://ja.wikipedia.org/wiki/ジョン・スミス']],
    ['検索 https://example.com/search?q=中文 です', ['https://example.com/search?q=中文']]
  ])('finds the urls in %s', (line, urls) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual(urls)
  })
})

describe('terminal http url parentheses', () => {
  it.each(CASES)('finds the url in %s', (line, url) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual([url])
    expect(TERMINAL_HTTP_URL_REGEX.exec(line)?.[0]).toBe(url)
  })

  it.each(MARKDOWN_LINK_CASES)('splits the markdown link %s', (line, urls) => {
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

  it.each(['const prefix = "https://" + host', 'https://. ', 'https://? x', 'https://[ '])(
    'matches no bare scheme in %s',
    (line) => {
      expect(TERMINAL_HTTP_URL_REGEX.exec(line)).toBeNull()
    }
  )
})

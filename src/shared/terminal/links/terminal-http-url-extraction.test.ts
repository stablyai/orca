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
  ['see https://x.com!Next', 'https://x.com']
]

const MARKDOWN_LINK_CASES: [line: string, urls: string[]][] = [
  ['[https://x.com/a](https://x.com/a)', ['https://x.com/a', 'https://x.com/a']],
  ['[https://x.com/a](https://x.com/b)', ['https://x.com/a', 'https://x.com/b']]
]

describe('terminal http url parentheses', () => {
  it.each([
    ['(see https://example.com/docs/API_(v2_(beta)))', 'https://example.com/docs/API_(v2_(beta))'],
    ['详见：https://example.com/a_(b_(c_(d)))。', 'https://example.com/a_(b_(c_(d)))'],
    ['https://example.com/a_(b_(c) now', 'https://example.com/a_'],
    ['https://example.com/a_(b_(c d))', 'https://example.com/a_']
  ])('finds the balanced URL in %s', (line, url) => {
    const startIndex = line.indexOf(url)
    expect(extractTerminalHttpLinks(line)).toEqual([
      { url, startIndex, endIndex: startIndex + url.length }
    ])
  })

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

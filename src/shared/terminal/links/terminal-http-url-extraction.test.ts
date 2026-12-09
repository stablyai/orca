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
  [
    'https://github.com/acme/web/tree/main/app/blog/[slug]',
    'https://github.com/acme/web/tree/main/app/blog/[slug]'
  ],
  ['see https://x.com/app/[...slug].', 'https://x.com/app/[...slug]'],
  ['[see https://x.com/a]', 'https://x.com/a'],
  ['https://x.com/app/[[...slug]]', 'https://x.com/app/[[...slug]]'],
  ['https://x.com/a(b[c])', 'https://x.com/a(b[c])'],
  ['https://x.com/a[b(c)]', 'https://x.com/a[b(c)]']
]

const MARKDOWN_LINK_CASES: [line: string, urls: string[]][] = [
  ['[https://x.com/a](https://x.com/a)', ['https://x.com/a', 'https://x.com/a']],
  ['[https://x.com/a](https://x.com/b)', ['https://x.com/a', 'https://x.com/b']],
  ['https://x.com/a[slug](https://y.com/b)', ['https://x.com/a[slug]', 'https://y.com/b']]
]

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

  it.each(['const prefix = "https://" + host', 'https://. ', 'https://? x', 'https://[ '])(
    'matches no bare scheme in %s',
    (line) => {
      expect(TERMINAL_HTTP_URL_REGEX.exec(line)).toBeNull()
    }
  )
})

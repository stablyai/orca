import { describe, expect, it } from 'vitest'
import { normalizeBrowserNavigationUrl } from './browser-url'
import { withoutLineBreaks } from './pasted-url-wrapping'

describe('withoutLineBreaks', () => {
  it('joins wrapped addresses across line breaks and indentation', () => {
    expect(withoutLineBreaks('http://127.0.0.1:9838/a/15?token=abcdef\n  ghijkl&step=2')).toBe(
      'http://127.0.0.1:9838/a/15?token=abcdefghijkl&step=2'
    )
    expect(withoutLineBreaks('https://\nexample.com/path')).toBe('https://example.com/path')
    expect(withoutLineBreaks('https://example.com\n/path')).toBe('https://example.com/path')
    expect(withoutLineBreaks('localhost:3000/docs\nlogin')).toBe('localhost:3000/docslogin')
    expect(withoutLineBreaks('[::1]:3000/docs\nlogin')).toBe('[::1]:3000/docslogin')
    expect(withoutLineBreaks('example.com./docs\nlogin')).toBe('example.com./docslogin')
    expect(withoutLineBreaks('http://127.0.0.1:9838/a/12 \n')).toBe('http://127.0.0.1:9838/a/12')
    expect(withoutLineBreaks('"https://example.com/a/b?token=abc\ndef"')).toBe(
      '"https://example.com/a/b?token=abcdef"'
    )
    expect(withoutLineBreaks('(https://en.wikipedia.org/wiki/Foo_(bar)\nbaz)')).toBe(
      '(https://en.wikipedia.org/wiki/Foo_(bar)baz)'
    )
    expect(withoutLineBreaks('"https://example.com/a\nb",')).toBe('"https://example.com/ab",')
    expect(withoutLineBreaks('<https://example.com/a\nb>.')).toBe('<https://example.com/ab>.')
    expect(withoutLineBreaks("'https://en.wikipedia.org/wiki/O\n'Brien'")).toBe(
      "'https://en.wikipedia.org/wiki/O'Brien'"
    )
  })

  it('keeps relative paths, malformed hosts, and closed wrappers space-separated', () => {
    expect(withoutLineBreaks('./My\nNotes.html')).toBe('./My Notes.html')
    expect(withoutLineBreaks('../My\nNotes.html')).toBe('../My Notes.html')
    expect(withoutLineBreaks('.hidden/My\nNotes.html')).toBe('.hidden/My Notes.html')
    expect(withoutLineBreaks('foo./bar\nbaz')).toBe('foo./bar baz')
    expect(withoutLineBreaks('a..b/c\nd')).toBe('a..b/c d')
    expect(withoutLineBreaks('[a]/b\nc')).toBe('[a]/b c')
    expect(withoutLineBreaks('"example.com/docs"\npricing')).toBe('"example.com/docs" pricing')
    expect(withoutLineBreaks('foo.bar\\baz/x\ny')).toBe('foo.bar\\baz/x y')
    expect(withoutLineBreaks('2.5/3\nplus')).toBe('2.5/3 plus')
    expect(withoutLineBreaks('foo=a.b/c\nd')).toBe('foo=a.b/c d')
    expect(withoutLineBreaks('"https://example.com/docs"\npricing')).toBe(
      '"https://example.com/docs" pricing'
    )
    expect(withoutLineBreaks('<https://example.com/docs>\npricing')).toBe(
      '<https://example.com/docs> pricing'
    )
    expect(withoutLineBreaks('(https://example.com/docs)\npricing')).toBe(
      '(https://example.com/docs) pricing'
    )
    expect(withoutLineBreaks('"https://example.com/docs",\n"next"')).toBe(
      '"https://example.com/docs", "next"'
    )
    expect(withoutLineBreaks('https://example.com/docs\n"other.com/x"')).toBe(
      'https://example.com/docs "other.com/x"'
    )
  })

  it('keeps explicit trailing whitespace before a line break and blank lines as spaces', () => {
    const query = withoutLineBreaks('example.com/docs \npricing')
    expect(query).toBe('example.com/docs pricing')
    expect(normalizeBrowserNavigationUrl(query, 'google')).toBe(
      'https://www.google.com/search?q=example.com%2Fdocs%20pricing'
    )

    const spacedFolder = withoutLineBreaks('github.com/acme/docs/blob/main/Release \r\nNotes/v2.md')
    expect(spacedFolder).toBe('github.com/acme/docs/blob/main/Release Notes/v2.md')
    expect(normalizeBrowserNavigationUrl(spacedFolder, 'google')).toBe(
      'https://github.com/acme/docs/blob/main/Release%20Notes/v2.md'
    )

    expect(withoutLineBreaks('https://example.com/a \nb')).toBe('https://example.com/a b')
    expect(withoutLineBreaks('https://example.com/a\n  b \n  c')).toBe('https://example.com/a b c')
    expect(withoutLineBreaks('https://example.com/docs\n\npricing')).toBe(
      'https://example.com/docs pricing'
    )
    expect(withoutLineBreaks('example.com/docs\n   \npricing')).toBe('example.com/docs pricing')
  })

  it('keeps lists of addresses, search operators, and outer spaces intact', () => {
    expect(withoutLineBreaks('https://example.com/a\nhttps://example.com/b')).toBe(
      'https://example.com/a https://example.com/b'
    )
    expect(withoutLineBreaks('file:///tmp/a.html\nfile:///tmp/b.html')).toBe(
      'file:///tmp/a.html file:///tmp/b.html'
    )
    expect(withoutLineBreaks('a.com/x\n"b.com/y"')).toBe('a.com/x "b.com/y"')
    expect(withoutLineBreaks('a.com/x\n../notes.md')).toBe('a.com/x ../notes.md')
    expect(withoutLineBreaks('a.com/x\n2.5/3')).toBe('a.com/x 2.5/3')
    expect(withoutLineBreaks('a.com/x\nfoo=a.b/c')).toBe('a.com/x foo=a.b/c')
    expect(withoutLineBreaks('site:example.com/docs\nlogin')).toBe('site:example.com/docs login')
    expect(withoutLineBreaks(' beta\ngamma')).toBe(' beta gamma')
    expect(withoutLineBreaks('alpha\nbeta ')).toBe('alpha beta ')
    expect(withoutLineBreaks('alpha\n')).toBe('alpha')
    expect(withoutLineBreaks('\n')).toBe('')
  })
})

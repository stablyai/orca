import { describe, expect, it } from 'vitest'
import { browserSiteDisplayKey } from './browser-site-display'

describe('browserSiteDisplayKey', () => {
  it('gives distinct keys to different local file URLs', () => {
    const first = browserSiteDisplayKey('file:///Users/x/artifacts-design.html')
    const second = browserSiteDisplayKey('file:///Users/x/practice-exam.html')

    expect(first).toBe('file:///Users/x/artifacts-design.html')
    expect(second).toBe('file:///Users/x/practice-exam.html')
    expect(first).not.toBe(second)
  })

  it('normalizes query, fragment, localhost host, and dot segments for the same file', () => {
    const base = 'file:///Users/x/artifacts-design.html'

    expect(browserSiteDisplayKey(`${base}#section-2`)).toBe(base)
    expect(browserSiteDisplayKey(`${base}?preview=1`)).toBe(base)
    expect(browserSiteDisplayKey(`${base}?preview=1#section-2`)).toBe(base)
    expect(browserSiteDisplayKey(`${base}?`)).toBe(base)
    expect(browserSiteDisplayKey(`${base}#`)).toBe(base)
    expect(browserSiteDisplayKey('file://localhost/Users/x/artifacts-design.html')).toBe(base)
    expect(browserSiteDisplayKey('file:///Users/x/sub/../artifacts-design.html')).toBe(base)
  })

  it('handles Windows drive and UNC file URLs per file', () => {
    expect(browserSiteDisplayKey('file:///C:/Users/x/a.html?v=1#top')).toBe(
      'file:///C:/Users/x/a.html'
    )
    expect(browserSiteDisplayKey('file:///C:/Users/x/b.html')).toBe('file:///C:/Users/x/b.html')
    expect(browserSiteDisplayKey('file://Server/Share/a.html#frag')).toBe(
      'file://server/Share/a.html'
    )
    expect(browserSiteDisplayKey('file://Server/Share/b.html')).toBe('file://server/Share/b.html')
  })

  it('keeps http and https URLs keyed by hostname without port', () => {
    expect(browserSiteDisplayKey('http://localhost:3000/app?x=1#top')).toBe('localhost')
    expect(browserSiteDisplayKey('http://localhost:5173/other')).toBe('localhost')
    expect(browserSiteDisplayKey('https://Example.COM:8443/docs?a=1#b')).toBe('example.com')
  })

  it('returns null for opaque, blank, or invalid URLs', () => {
    expect(browserSiteDisplayKey('about:blank')).toBeNull()
    expect(browserSiteDisplayKey('data:text/html,hello')).toBeNull()
    expect(browserSiteDisplayKey('')).toBeNull()
    expect(browserSiteDisplayKey('not a url')).toBeNull()
  })
})

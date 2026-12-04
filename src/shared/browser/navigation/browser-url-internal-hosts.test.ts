import { describe, expect, it } from 'vitest'
import { looksLikeSearchQuery, normalizeBrowserNavigationUrl } from './browser-url'

describe('internal addresses with paths or query params', () => {
  it('navigates single-label hosts with paths, queries, or fragments instead of searching', () => {
    expect(normalizeBrowserNavigationUrl('intranet/docs?token=secret', 'google')).toBe(
      'https://intranet/docs?token=secret'
    )
    expect(normalizeBrowserNavigationUrl('go/design', 'google')).toBe('https://go/design')
    expect(normalizeBrowserNavigationUrl('staging?api_key=123', 'google')).toBe(
      'https://staging/?api_key=123'
    )
    expect(normalizeBrowserNavigationUrl('intranet/', 'google')).toBe('https://intranet/')
    expect(normalizeBrowserNavigationUrl('intranet#section', 'google')).toBe(
      'https://intranet/#section'
    )
  })

  it('keeps bare single words and prose questions as search queries', () => {
    expect(looksLikeSearchQuery('intranet')).toBe(true)
    expect(looksLikeSearchQuery('why?')).toBe(true)
    expect(looksLikeSearchQuery('react hooks')).toBe(true)
    expect(normalizeBrowserNavigationUrl('why?', 'google')).toBe(
      'https://www.google.com/search?q=why%3F'
    )
    expect(normalizeBrowserNavigationUrl('c#', 'google')).toBe(
      'https://www.google.com/search?q=c%23'
    )
  })

  it('keeps numeric fractions as search queries instead of IPv4 single-label hosts', () => {
    expect(looksLikeSearchQuery('24/7')).toBe(true)
    expect(looksLikeSearchQuery('9/11')).toBe(true)
    expect(looksLikeSearchQuery('3/4')).toBe(true)
    expect(normalizeBrowserNavigationUrl('24/7', 'google')).toBe(
      'https://www.google.com/search?q=24%2F7'
    )
    expect(normalizeBrowserNavigationUrl('9/11', 'google')).toBe(
      'https://www.google.com/search?q=9%2F11'
    )
    expect(normalizeBrowserNavigationUrl('3/4', 'google')).toBe(
      'https://www.google.com/search?q=3%2F4'
    )
  })

  it('opens private IPv4 addresses over http and public ones over https', () => {
    expect(normalizeBrowserNavigationUrl('192.168.1.20:3000', 'google')).toBe(
      'http://192.168.1.20:3000/'
    )
    expect(normalizeBrowserNavigationUrl('10.0.0.5/app?x=1', 'google')).toBe(
      'http://10.0.0.5/app?x=1'
    )
    expect(normalizeBrowserNavigationUrl('100.64.0.1:3000', 'google')).toBe(
      'http://100.64.0.1:3000/'
    )
    expect(normalizeBrowserNavigationUrl('172.31.0.2:8080', 'google')).toBe(
      'http://172.31.0.2:8080/'
    )
    expect(normalizeBrowserNavigationUrl('172.32.0.2:8080', 'google')).toBe(
      'https://172.32.0.2:8080/'
    )
    expect(normalizeBrowserNavigationUrl('8.8.8.8', 'google')).toBe('https://8.8.8.8/')
    expect(normalizeBrowserNavigationUrl('192.168.1.20:443', 'google')).toBe(
      'https://192.168.1.20/'
    )
    expect(normalizeBrowserNavigationUrl('https://192.168.1.20:3000', 'google')).toBe(
      'https://192.168.1.20:3000/'
    )
  })
})

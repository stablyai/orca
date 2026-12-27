import { describe, expect, it } from 'vitest'
import { normalizeBrowserNavigationUrl } from './browser-url'
import { isSearchableUnknownSchemeInput } from './unknown-scheme-search'

describe('unknown scheme search operators', () => {
  it.each([
    ['site:github.com', 'site%3Agithub.com'],
    ['inurl:login', 'inurl%3Alogin'],
    ['from:alice@example.com', 'from%3Aalice%40example.com']
  ])('searches the standalone operator %s from the address bar', (input, query) => {
    expect(isSearchableUnknownSchemeInput(input, new URL(input))).toBe(true)
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(
      `https://www.google.com/search?q=${query}`
    )
  })

  it('keeps URI-shaped, port-like and non-operator unknown schemes out of search', () => {
    for (const input of ['site://github.com', 'site:443', 'zoommtg:12345', 'javascript:alert(1)']) {
      expect(isSearchableUnknownSchemeInput(input, new URL(input))).toBe(false)
    }
  })

  it('keeps prose search behaviour intact', () => {
    expect(normalizeBrowserNavigationUrl('site:github.com orca', 'google')).toBe(
      'https://www.google.com/search?q=site%3Agithub.com%20orca'
    )
  })
})

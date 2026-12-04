import { expect, it } from 'vitest'
import { normalizeBrowserNavigationUrl } from './browser-url'

it('searches for spaced text that parses as an unknown URL scheme, only where search is enabled', () => {
  const pastedError = 'TypeError: Cannot read properties of undefined'

  expect(normalizeBrowserNavigationUrl(pastedError, 'google')).toBe(
    'https://www.google.com/search?q=TypeError%3A%20Cannot%20read%20properties%20of%20undefined'
  )
  expect(normalizeBrowserNavigationUrl('site:github.com orca', 'google')).toBe(
    'https://www.google.com/search?q=site%3Agithub.com%20orca'
  )
  // host:port text stays an invalid address, however its path is separated or broken up.
  const hostPortText = [
    'devbox:3000/foo bar',
    'intranet:8080/docs page',
    'intranet:8080?q=a b',
    'intranet:8080#top section',
    'devbox:3000\\foo bar',
    'intranet:8080/docs page\nmore text',
    'intranet:80\t80/docs page',
    'intranet:8080 /private report',
    'intranet:8080 ?q=a b',
    'intranet:8080\u00a0/private report'
  ]
  expect(hostPortText.filter((text) => normalizeBrowserNavigationUrl(text, 'google'))).toEqual([])
  expect(normalizeBrowserNavigationUrl('error:404 not found', 'google')).toBe(
    'https://www.google.com/search?q=error%3A404%20not%20found'
  )
  expect(normalizeBrowserNavigationUrl(pastedError)).toBe(null)
  expect(normalizeBrowserNavigationUrl('javascript: alert(1)')).toBe(null)
  expect(normalizeBrowserNavigationUrl('javascript:alert(1)', 'google')).toBe(null)
  expect(normalizeBrowserNavigationUrl('mailto:a@b.com', 'google')).toBe(null)
})

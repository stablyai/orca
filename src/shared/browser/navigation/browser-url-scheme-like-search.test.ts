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
  expect(normalizeBrowserNavigationUrl(pastedError)).toBe(null)
  expect(normalizeBrowserNavigationUrl('javascript: alert(1)')).toBe(null)
  expect(normalizeBrowserNavigationUrl('javascript:alert(1)', 'google')).toBe(null)
  expect(normalizeBrowserNavigationUrl('mailto:a@b.com', 'google')).toBe(null)
})

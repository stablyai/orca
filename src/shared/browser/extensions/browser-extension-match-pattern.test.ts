import { describe, expect, it } from 'vitest'
import {
  matchesExtensionMatchPattern,
  parseExtensionMatchPattern
} from './browser-extension-match-pattern'

describe('matchesExtensionMatchPattern file-scheme denial', () => {
  it('never matches file:// URLs even for <all_urls> or file://* patterns', () => {
    expect(matchesExtensionMatchPattern('<all_urls>', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('file:///*', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('<all_urls>', 'https://example.com/app')).toBe(true)
  })
})

describe('matchesExtensionMatchPattern port', () => {
  it('matches only the named port, and any port for a bare host or :*, like Chrome', () => {
    const pattern = 'http://localhost:3000/*'
    expect(matchesExtensionMatchPattern(pattern, 'http://localhost:3000/app')).toBe(true)
    expect(matchesExtensionMatchPattern(pattern, 'http://localhost:4000/app')).toBe(false)
    expect(matchesExtensionMatchPattern('https://example.com:443/*', 'https://example.com/')).toBe(
      true
    )
    expect(matchesExtensionMatchPattern('*://localhost:*/*', 'http://localhost:5173/')).toBe(true)
    expect(matchesExtensionMatchPattern('http://localhost/*', 'http://localhost:5173/')).toBe(true)
    expect(matchesExtensionMatchPattern('http://[::1]:8080/*', 'http://[::1]:8080/')).toBe(true)
  })

  it.each([
    ['http://localhost:3000/*', 'http://localhost:30000/app'],
    ['http://localhost:3000/*', 'http://localhost/app'],
    ['https://example.com:8443/*', 'https://example.com/'],
    ['http://localhost:abc/*', 'http://localhost/app'],
    ['http://localhost:/*', 'http://localhost/app'],
    ['*://localhost:3000/*', 'http://localhost:3000/'],
    ['*://localhost:443/*', 'https://localhost/']
  ])('%s does not match %s', (pattern, url) => {
    expect(matchesExtensionMatchPattern(pattern, url)).toBe(false)
  })
})

describe('parseExtensionMatchPattern host and port bounds', () => {
  it.each([
    'https:///path',
    'http://:8080/*',
    '*:///*',
    'file://:80/*',
    'https://example.com:65536/*'
  ])('rejects invalid pattern %s', (pattern) => {
    expect(parseExtensionMatchPattern(pattern)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { matchesExtensionMatchPattern } from './browser-extension-match-pattern'

describe('matchesExtensionMatchPattern file-scheme denial', () => {
  it('never matches file:// URLs even for <all_urls> or file://* patterns', () => {
    expect(matchesExtensionMatchPattern('<all_urls>', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('file:///*', 'file:///etc/hosts')).toBe(false)
    expect(matchesExtensionMatchPattern('<all_urls>', 'https://example.com/app')).toBe(true)
  })
})

describe('matchesExtensionMatchPattern path ending in /*', () => {
  it('also matches the path without its trailing slash, as Chrome does', () => {
    const pattern = 'https://github.com/stablyai/*'
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stablyai')).toBe(true)
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stablyai/')).toBe(true)
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stablyai/orca')).toBe(true)
  })

  it('keeps rejecting paths that only share the start of a segment', () => {
    const pattern = 'https://github.com/stablyai/*'
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stablyai-labs')).toBe(false)
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stably')).toBe(false)
    expect(matchesExtensionMatchPattern(pattern, 'https://github.com/stablyai?tab=repos')).toBe(
      false
    )
  })
})

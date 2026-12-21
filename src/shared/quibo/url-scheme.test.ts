import { describe, expect, it } from 'vitest'
import { isQuiboOrOrcaPairUrl, isQuiboOrOrcaProtocol, isQuiboOrOrcaUrl } from './url-scheme'

describe('quibo url-scheme helpers', () => {
  it('accepts quibo: and orca: protocols', () => {
    expect(isQuiboOrOrcaProtocol('quibo:')).toBe(true)
    expect(isQuiboOrOrcaProtocol('orca:')).toBe(true)
    expect(isQuiboOrOrcaProtocol('QUIBO:')).toBe(true)
    expect(isQuiboOrOrcaProtocol('https:')).toBe(false)
  })

  it('detects quibo:// and orca:// URLs', () => {
    expect(isQuiboOrOrcaUrl('quibo://pair?code=abc')).toBe(true)
    expect(isQuiboOrOrcaUrl('orca://pair?code=abc')).toBe(true)
    expect(isQuiboOrOrcaUrl('https://example.com')).toBe(false)
    expect(isQuiboOrOrcaPairUrl('quibo://pair?code=abc')).toBe(true)
    expect(isQuiboOrOrcaPairUrl('orca://pair?code=abc')).toBe(true)
    expect(isQuiboOrOrcaPairUrl('quibo://bot/123')).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { sanitizeHostMonogram, suggestHostMonogram } from './host-monogram'

describe('suggestHostMonogram', () => {
  it('reads host names like people do', () => {
    expect(suggestHostMonogram('build-box')).toBe('B')
    expect(suggestHostMonogram('ci@vps-01')).toBe('C')
    expect(suggestHostMonogram('the-builder')).toBe('B')
  })

  it('steps to another letter when the first is taken', () => {
    expect(suggestHostMonogram('build-box', ['B'])).toBe('L')
    // Consonants carry a word's shape, so they come before the next vowel.
    expect(suggestHostMonogram('box', ['B'])).toBe('X')
  })
})

describe('sanitizeHostMonogram', () => {
  it('keeps one letter or digit and ignores the rest', () => {
    expect(sanitizeHostMonogram(' ab ')).toBe('A')
    expect(sanitizeHostMonogram('7')).toBe('7')
    expect(sanitizeHostMonogram('--')).toBeNull()
    expect(sanitizeHostMonogram(undefined)).toBeNull()
    // Uppercasing must not break the one-character contract (ß uppercases to SS).
    expect(sanitizeHostMonogram('ß')).toBe('S')
  })
})

import { describe, expect, it } from 'vitest'
import { createPaletteQueryToken } from './palette-query'
import { isWithinOnePaletteEdit } from './typo-distance'

function isOneEdit(a: string, b: string): boolean {
  return isWithinOnePaletteEdit(createPaletteQueryToken(a, 0), createPaletteQueryToken(b, 0))
}

describe('palette typo distance', () => {
  it('counts one edit per code point', () => {
    expect(isOneEdit('termnal', 'terminal')).toBe(true)
    expect(isOneEdit('setings', 'settings')).toBe(true)
    expect(isOneEdit('terminal', 'termianl')).toBe(false)
    expect(isOneEdit('ab\u{1D41A}d', 'abxd')).toBe(true)
    expect(isOneEdit('\u{1D41A}\u{1D41B}\u{1D41C}\u{1D41D}', '\u{1D41A}\u{1D41B}\u{1D41C}')).toBe(
      true
    )
    expect(
      isOneEdit('\u{1D41A}\u{1D41B}\u{1D41C}\u{1D41D}', '\u{1D41A}\u{1D41C}\u{1D41C}\u{1D41E}')
    ).toBe(false)
    expect(isOneEdit('\u{20BB7}\u{20BB7}', '\u{20BB7}\u{20BB8}')).toBe(true)
    expect(isOneEdit('\u{20BB7}\u{20BB7}\u{20BB7}', '\u{20BB7}\u{20BB8}\u{20BB9}')).toBe(false)
  })
})

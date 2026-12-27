import { describe, expect, it } from 'vitest'
import { toSafeDisplayBlock, toSafeDisplayLine } from './display-text-safety'

describe('toSafeDisplayLine', () => {
  it('keeps words apart across a NEL (U+0085) line break', () => {
    expect(toSafeDisplayLine('Fix login\u0085then tests')).toBe('Fix login then tests')
    expect(toSafeDisplayLine('\u0085Fix login \u0085\r\n then tests\u0085')).toBe(
      'Fix login then tests'
    )
  })

  it('removes U+FEFF without splitting words or doubling spaces', () => {
    expect(toSafeDisplayLine('pay\uFEFFpal')).toBe('paypal')
    expect(toSafeDisplayLine('\uFEFFFix \uFEFF login\uFEFF')).toBe('Fix login')
  })
})

describe('toSafeDisplayBlock', () => {
  it('keeps the indentation and blank lines of a pre-wrap block', () => {
    expect(toSafeDisplayBlock('  indented first line\nsecond line')).toBe(
      '  indented first line\nsecond line'
    )
    expect(toSafeDisplayBlock('line one\n  indented last line')).toBe('line one\n  indented last line')
    expect(toSafeDisplayBlock('\n\nbody\n\n')).toBe('\n\nbody\n\n')
  })

  it('still normalizes line endings and removes hiding characters', () => {
    expect(toSafeDisplayBlock('a\r\nb\u2028c\u200bd')).toBe('a\nb\ncd')
  })
})

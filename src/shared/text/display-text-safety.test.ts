import { describe, expect, it } from 'vitest'
import { toSafeDisplayLine } from './display-text-safety'

describe('toSafeDisplayLine', () => {
  it('keeps words apart across a NEL (U+0085) line break', () => {
    expect(toSafeDisplayLine('Fix login\u0085then tests')).toBe('Fix login then tests')
    expect(toSafeDisplayLine('\u0085Fix login \u0085\r\n then tests\u0085')).toBe(
      'Fix login then tests'
    )
  })
})

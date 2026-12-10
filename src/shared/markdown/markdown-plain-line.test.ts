import { describe, expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

// #63059: the combined single-character emphasis regex corrupted spans holding
// the other delimiter and stripped mismatched pairs. Two per-delimiter passes
// keep `*snake_case*`, `_2 * 3 = 6_` and `2 * 3 * 4 in snake_case_name` intact
// while still stripping well-formed emphasis.
describe('markdownPlainLine emphasis stripping (#63059)', () => {
  it('strips *...* containing underscores', () => {
    expect(markdownPlainLine('*snake_case*')).toBe('snake_case')
  })

  it('strips _..._ containing asterisks', () => {
    expect(markdownPlainLine('_2 * 3 = 6_')).toBe('2 * 3 = 6')
  })

  it('keeps mismatched delimiters literal', () => {
    expect(markdownPlainLine('*mixed_')).toBe('*mixed_')
  })

  it('keeps a trailing-space span literal', () => {
    expect(markdownPlainLine('*trailing *')).toBe('*trailing *')
  })

  it('still strips well-formed emphasis and bold', () => {
    expect(markdownPlainLine('*normal emphasis*')).toBe('normal emphasis')
    expect(markdownPlainLine('**bold** stays')).toBe('bold stays')
  })

  it('keeps multiplication expressions in snake_case names literal', () => {
    expect(markdownPlainLine('2 * 3 * 4 in snake_case_name')).toBe('2 * 3 * 4 in snake_case_name')
  })
})

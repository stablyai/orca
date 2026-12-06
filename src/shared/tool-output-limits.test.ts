import { expect, it } from 'vitest'
import { alignTextOffset, capToolOutput, pageOfText } from './tool-output-limits'

it('never splits an astral character at a page or truncation boundary', () => {
  const text = `${'a'.repeat(15_999)}\u{1f600}z`
  expect(pageOfText(text).nextOffset).toBe(15_999)
  expect(pageOfText(text, 15_999)).toEqual({ text: '\u{1f600}z', total: 16_002 })
  expect(capToolOutput('ab\u{1f600}z', 'Read a smaller page.', 3)).toBe(
    'ab\n[Orca: truncated at 2 of 5 characters. Read a smaller page.]'
  )
})

it('skips a leading low surrogate when an explicit offset lands mid-pair', () => {
  expect(alignTextOffset('\u{1f600}abc', 1)).toBe(2)
  expect(alignTextOffset('x\u{1f600}y', 2)).toBe(3)
  expect(pageOfText('\u{1f600}abc', 1)).toEqual({ text: 'abc', total: 5 })
  expect(pageOfText('x\u{1f600}y', 2)).toEqual({ text: 'y', total: 4 })
})

it('always makes forward progress on small page sizes and never emits a zero-progress nextOffset', () => {
  expect(pageOfText('\u{1f600}z', 0, 1)).toEqual({
    text: '\u{1f600}',
    total: 3,
    nextOffset: 2
  })
  expect(pageOfText('\u{1f600}z', 2, 1)).toEqual({ text: 'z', total: 3 })
  expect(pageOfText('abc', 0, 0)).toEqual({ text: '', total: 3 })
  expect(pageOfText('abc', 0, 0.5)).toEqual({ text: '', total: 3 })
})

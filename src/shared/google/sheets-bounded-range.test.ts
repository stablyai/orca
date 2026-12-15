import { expect, it } from 'vitest'
import { boundedSheetA1, boundedSheetRange } from './sheets-bounded-range'

it('keeps destructive ranges bounded and converts inclusive A1 endpoints without losing cells', () => {
  const range = boundedSheetRange('$b$2:$aa$10')
  expect(range).toEqual({
    startRowIndex: 1,
    endRowIndex: 10,
    startColumnIndex: 1,
    endColumnIndex: 27
  })
  expect(range && boundedSheetA1(range)).toBe('B2:AA10')
  expect(boundedSheetRange('A1')).toEqual({
    startRowIndex: 0,
    endRowIndex: 1,
    startColumnIndex: 0,
    endColumnIndex: 1
  })
  for (const value of [
    'A:A',
    '2:3',
    'A1:',
    'A0:B2',
    'B2:A9',
    'A9:B2',
    'Tab!A1',
    'A9007199254740993'
  ]) {
    expect(boundedSheetRange(value)).toBeNull()
  }
})

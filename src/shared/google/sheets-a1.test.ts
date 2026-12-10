import { describe, expect, it } from 'vitest'
import { quotedTab, sheetTable, splitA1 } from './sheets-a1'

describe('splitA1', () => {
  it('parses quoted tab-only ranges even when the tab name contains ! or quotes', () => {
    expect(splitA1(quotedTab('Q4! plan'))).toEqual({
      tab: 'Q4! plan',
      cells: '',
      row: 1,
      column: 1
    })
    expect(splitA1(quotedTab("Bob's Q4! plan"))).toEqual({
      tab: "Bob's Q4! plan",
      cells: '',
      row: 1,
      column: 1
    })
    expect(splitA1("'Q4 plan'")).toEqual({
      tab: 'Q4 plan',
      cells: '',
      row: 1,
      column: 1
    })
  })

  it('parses absolute and mixed $-anchored A1 cell references', () => {
    expect(splitA1("'Q4! plan'!$B$2:$F$40")).toEqual({
      tab: 'Q4! plan',
      cells: '$B$2:$F$40',
      row: 2,
      column: 2
    })
    expect(splitA1('Sheet1!B$2:F$40')).toEqual({
      tab: 'Sheet1',
      cells: 'B$2:F$40',
      row: 2,
      column: 2
    })
    expect(splitA1('$AA$10:$AB$20')).toEqual({
      cells: '$AA$10:$AB$20',
      row: 10,
      column: 27
    })
    expect(splitA1('$2:$40')).toEqual({
      cells: '$2:$40',
      row: 2,
      column: 1
    })
    expect(splitA1('$B:$F')).toEqual({
      cells: '$B:$F',
      row: 1,
      column: 2
    })
  })
})

it('shows every newline spelling in a cell as one line-break marker', () => {
  expect(sheetTable([['A\rB\r\nC\nD|E']], { row: 1, column: 1 })).toBe(
    'row | A\n1 | A ⏎ B ⏎ C ⏎ D\\|E'
  )
})

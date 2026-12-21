import { expect, it } from 'vitest'
import { sheetTable } from './sheets-a1'

it('shows every newline spelling in a cell as one line-break marker', () => {
  expect(sheetTable([['A\rB\r\nC\nD|E']], { row: 1, column: 1 })).toBe(
    'row | A\n1 | A ⏎ B ⏎ C ⏎ D\\|E'
  )
})

import { columnLetters, columnNumber } from './sheets-a1'

export type BoundedSheetRange = {
  startRowIndex: number
  endRowIndex: number
  startColumnIndex: number
  endColumnIndex: number
}

export function boundedSheetRange(value: string): BoundedSheetRange | null {
  const match = /^\$?([A-Za-z]{1,3})\$?([1-9]\d*)(?::\$?([A-Za-z]{1,3})\$?([1-9]\d*))?$/.exec(
    value.trim()
  )
  if (!match) {
    return null
  }
  const firstRow = Number(match[2])
  const lastRow = Number(match[4] ?? match[2])
  const firstColumn = columnNumber(match[1])
  const lastColumn = columnNumber(match[3] ?? match[1])
  if (
    !Number.isSafeInteger(firstRow) ||
    !Number.isSafeInteger(lastRow) ||
    firstRow > lastRow ||
    firstColumn > lastColumn
  ) {
    return null
  }
  return {
    startRowIndex: firstRow - 1,
    endRowIndex: lastRow,
    startColumnIndex: firstColumn - 1,
    endColumnIndex: lastColumn
  }
}

export function boundedSheetA1(range: BoundedSheetRange): string {
  const first = `${columnLetters(range.startColumnIndex + 1)}${range.startRowIndex + 1}`
  const last = `${columnLetters(range.endColumnIndex)}${range.endRowIndex}`
  return first === last ? first : `${first}:${last}`
}

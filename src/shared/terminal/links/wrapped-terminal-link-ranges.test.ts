import { describe, expect, it } from 'vitest'
import {
  buildHardWrappedPathLogicalLineCandidates,
  rangeForParsedFileLink
} from './wrapped-terminal-link-ranges'

type TestBufferLine = {
  isWrapped: boolean
  length: number
  getCell: (_index: number) => undefined
  translateToString: (
    trimRight?: boolean,
    startColumn?: number,
    endColumn?: number,
    outColumns?: number[]
  ) => string
}

function makeBufferLine(text: string, columns: number[]): TestBufferLine {
  return {
    isWrapped: false,
    length: text.length,
    getCell: () => undefined,
    translateToString: (
      _trimRight?: boolean,
      startColumn = 0,
      endColumn = text.length,
      outColumns?: number[]
    ) => {
      if (outColumns) {
        outColumns.length = 0
        for (let index = startColumn; index <= endColumn; index++) {
          outColumns.push(columns[index] ?? index)
        }
      }
      return text.slice(startColumn, endColumn)
    }
  }
}

function makeCjkCellColumns(text: string): number[] {
  const columns = [0]
  let terminalColumn = 0
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index)
    if (codePoint === undefined) {
      break
    }
    const codeUnitLength = codePoint > 0xffff ? 2 : 1
    if (codeUnitLength === 2) {
      columns.push(terminalColumn)
    }
    terminalColumn += codePoint > 0xff ? 2 : 1
    columns.push(terminalColumn)
    index += codeUnitLength
  }
  return columns
}

describe('buildHardWrappedPathLogicalLineCandidates', () => {
  it('reconstructs a CJK continuation row without sibling path content', () => {
    const firstFragment = '/tmp/orca-link-fixture/产'
    const secondFragment = '物/final-排版𠮷.html'
    const expectedPath = firstFragment + secondFragment
    const firstRow = `Rendered target: ${firstFragment}`
    const firstRowColumns = makeCjkCellColumns(firstRow)
    const secondRowColumns = makeCjkCellColumns(secondFragment)
    const rows = [
      makeBufferLine(firstRow, firstRowColumns),
      makeBufferLine(secondFragment, secondRowColumns)
    ]
    const buffer = { getLine: (y: number) => rows[y] }

    for (const physicalRow of [1, 2]) {
      const candidate = buildHardWrappedPathLogicalLineCandidates(buffer, physicalRow).find(
        (item) => item.text === expectedPath
      )

      expect(candidate?.rows.map((row) => row.text)).toEqual([firstFragment, secondFragment])
      expect(candidate?.text).toBe(expectedPath)
      expect(rangeForParsedFileLink(candidate!, 0, expectedPath.length)).toEqual({
        start: { x: firstRowColumns[firstRow.indexOf(firstFragment)] + 1, y: 1 },
        end: { x: secondRowColumns[secondFragment.length], y: 2 }
      })
    }
  })
})

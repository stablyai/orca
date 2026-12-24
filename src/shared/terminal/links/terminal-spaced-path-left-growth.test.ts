import { describe, expect, it } from 'vitest'
import { allReadings, readingsAt } from './terminal-file-link-readings.test-support'

// rg, grep and git grep print these paths unquoted; the reading must start at the first folder.
describe('relative paths whose first folder contains a space', () => {
  it.each([
    ['My Docs/a.txt:1:hello', 'a.txt', 'My Docs/a.txt', 1],
    ['My Docs/report.md:hello', 'report.md', 'My Docs/report.md', null],
    ['My Docs/Makefile:12:hello', 'Makefile', 'My Docs/Makefile', 12],
    ['modified:   My Docs/a.txt', 'a.txt', 'My Docs/a.txt', null],
    ['rg: My Docs/report.md:3:miss', 'report.md', 'My Docs/report.md', 3]
  ])(
    'reads the first folder a tool prints before the relative path in %s',
    (lineText, tapText, pathText, line) => {
      expect(readingsAt(lineText, lineText.indexOf(tapText))).toContainEqual({
        pathText,
        line,
        column: null
      })
    }
  )

  it.each(['src/a.ts src/b.ts', 'a.ts src/b.ts'])(
    'does not join the dense list %s into one path',
    (lineText) => {
      expect(
        readingsAt(lineText, lineText.indexOf('b.ts')).map((reading) => reading.pathText)
      ).not.toContain(lineText)
    }
  )

  it.each([
    ['I moved the parser to src/lib/parser.ts', 1],
    ['I moved the whole parser with all of its helper code to src/lib/parser.ts', 0],
    ['I moved src/a.ts and then the parser to src/lib/parser.ts', 1]
  ])('asks the host about few guesses in the sentence %s', (lineText, guessCount) => {
    expect(allReadings(lineText).filter((reading) => /\s/.test(reading.pathText))).toHaveLength(
      guessCount
    )
  })
})

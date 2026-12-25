import { describe, expect, it } from 'vitest'
import { allReadings } from './terminal-file-link-readings.test-support'
import { readGrepContextLineLinks } from './terminal-grep-context-line-link'

describe('terminal grep context lines', () => {
  it('reads the file and line of a grep -n context line', () => {
    const located = (lineText: string) =>
      allReadings(lineText).map(({ pathText, line, displayText }) => [pathText, line, displayText])
    expect(located('src/a.ts-11-  const y = 1')).toContainEqual(['src/a.ts', 11, 'src/a.ts-11'])
    // A name may itself hold `-12-`; both splits are offered and the host keeps the one that exists.
    expect(located('src/a.ts-12-b.ts-11-x')).toEqual(
      expect.arrayContaining([
        ['src/a.ts', 12, 'src/a.ts-12'],
        ['src/a.ts-12-b.ts', 11, 'src/a.ts-12-b.ts-11']
      ])
    )
    expect(located('src/config.yaml-template-11-key: 1')).toContainEqual([
      'src/config.yaml-template',
      11,
      'src/config.yaml-template-11'
    ])
    expect(located('see src/a.ts-11-x')).not.toContainEqual(['src/a.ts', 11, 'src/a.ts-11'])
  })

  it('offers the context line for a grep -nH -B1 result without a directory', () => {
    expect(allReadings('app.ts-1-const port = 3000')).toContainEqual({
      pathText: 'app.ts',
      line: 1,
      column: null,
      startIndex: 0,
      endIndex: 8,
      displayText: 'app.ts-1'
    })
  })

  it('offers overlapping splits and needs an extension on the file name', () => {
    const splits = (word: string) =>
      readGrepContextLineLinks(word).map(({ pathText, line }) => [pathText, line])
    expect(splits('src/a.ts-1-2-x')).toEqual([
      ['src/a.ts', 1],
      ['src/a.ts-1', 2]
    ])
    expect(splits('src/v1.2/Makefile-3-x')).toEqual([])
    expect(splits('C:\\v1.2\\Makefile-3-x')).toEqual([])
    expect(splits('src/a.ts-0-x')).toEqual([])
  })
})

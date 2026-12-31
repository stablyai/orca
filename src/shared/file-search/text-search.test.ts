import { describe, expect, it } from 'vitest'

import {
  buildSubmatchRegex,
  createAccumulator,
  ingestGitGrepLine,
  ingestRgJsonLine
} from './text-search'
import { singleIncludeFolderSegments } from './text-search-glob-patterns'

describe('ingestRgJsonLine', () => {
  const makeMatch = (
    path: string,
    line: number,
    subs: { start: number; end: number }[],
    text = 'abc'
  ) =>
    JSON.stringify({
      type: 'match',
      data: {
        path: { text: path },
        line_number: line,
        lines: { text: `${text}\n` },
        submatches: subs
      }
    })

  it('stops at maxResults and sets truncated synchronously', () => {
    const acc = createAccumulator()
    const verdict = ingestRgJsonLine(
      makeMatch('/root/a.ts', 1, [
        { start: 0, end: 1 },
        { start: 2, end: 3 },
        { start: 4, end: 5 }
      ]),
      '/root',
      acc,
      2
    )
    expect(verdict).toBe('stop')
    expect(acc.truncated).toBe(true)
    expect(acc.totalMatches).toBe(2)
    expect(Array.from(acc.fileMap.values())[0].matchCount).toBe(2)
  })

  it('skips a line without a submatch unless it is blank or unterminated', () => {
    // rg sends [] for `// setup` when searching (?<!\s)//, for blank lines that match ^(?!foo),
    // and for a last line without a newline that matches (?<!;)$.
    const acc = createAccumulator()
    ingestRgJsonLine(makeMatch('/root/a.ts', 2, [], '// setup'), '/root', acc, 100)
    ingestRgJsonLine(
      makeMatch('/root/a.ts', 3, [{ start: 6, end: 8 }], 'run();// TODO'),
      '/root',
      acc,
      100
    )
    ingestRgJsonLine(makeMatch('/root/a.ts', 4, [], ''), '/root', acc, 100)
    ingestRgJsonLine(makeMatch('/root/a.ts', 5, [], '\r'), '/root', acc, 100)
    ingestRgJsonLine(
      makeMatch('/root/a.ts', 6, [], 'end').replace('end\\n', 'end'),
      '/root',
      acc,
      100
    )
    expect(Array.from(acc.fileMap.values())[0].matches.map(({ line }) => line)).toEqual([
      3, 4, 5, 6
    ])
  })
})

describe('ingestGitGrepLine', () => {
  it('parses git grep null-delimited line, finds all submatch positions', () => {
    const acc = createAccumulator()
    const re = buildSubmatchRegex('foo', {})
    const verdict = ingestGitGrepLine('src/a.ts\x005\x00foo and foo again\n', '/root', re, acc, 100)
    expect(verdict).toBe('continue')
    const f = Array.from(acc.fileMap.values())[0]
    expect(f.matchCount).toBe(2)
    expect(f.matches).toHaveLength(2)
    expect(f.matches[0]).toMatchObject({ line: 5, column: 1 })
    expect(f.matches[1]).toMatchObject({ line: 5, column: 9 })
  })

  it('does not treat colons in matched content as the line-number delimiter', () => {
    const acc = createAccumulator()
    const re = buildSubmatchRegex('reportError(', {})
    ingestGitGrepLine(
      "src/a.ts\x0010\x00reportError(err, { action: 'save' })\n",
      '/root',
      re,
      acc,
      100
    )
    const f = Array.from(acc.fileMap.values())[0]
    expect(f.matchCount).toBe(1)
    expect(f.matches).toHaveLength(1)
    expect(f.matches[0]).toMatchObject({ line: 10, column: 1, matchLength: 12 })
  })

  it('handles colons in filenames via null delimiter', () => {
    const acc = createAccumulator()
    const re = buildSubmatchRegex('x', {})
    ingestGitGrepLine('weird:name.ts\x001\x00x', '/root', re, acc, 100)
    const f = Array.from(acc.fileMap.values())[0]
    expect(f.relativePath).toBe('weird:name.ts')
  })
})

it('reads a backslash in an included folder name as a separator only on Windows', () => {
  expect(singleIncludeFolderSegments('..\\\\outside/**', 'win32')).toBeNull()
  expect(singleIncludeFolderSegments('..\\\\outside/**', 'linux')).toEqual(['..\\outside'])
})

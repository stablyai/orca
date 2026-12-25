import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

describe('terminal file label locations', () => {
  it.each([
    ['Breakpoint 1 at 0x1155: file a.c, line 3.', 'a.c', 3],
    ['Assertion failed: (x > 0), function main, file a.c, line 12.', 'a.c', 12],
    ['    file a.c, line 4.', 'a.c', 4],
    ['file a.c, line 5', 'a.c', 5],
    ['ASSERT: "x" in file a.cpp, line 12', 'a.cpp', 12],
    ['Error in file a.c, line 12', 'a.c', 12],
    ['Modified file src/main.ts, line 12.', 'src/main.ts', 12],
    ['source file src/main.ts, line 12', 'src/main.ts', 12]
  ])('reads the line from the file label in %s', (lineText, pathText, line) => {
    expect(extractTerminalFileLinks(lineText)).toMatchObject([{ pathText, line, column: null }])
  })

  it('does not read a line when `file` only ends another word', () => {
    expect(extractTerminalFileLinks('profile a.c, line 3.')).toMatchObject([
      { pathText: 'a.c', line: null }
    ])
  })
})

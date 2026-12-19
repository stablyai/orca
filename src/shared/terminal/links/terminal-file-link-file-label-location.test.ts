import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

describe('terminal file label locations', () => {
  it.each([
    'Breakpoint 1 at 0x1155: file a.c, line 3.',
    'Assertion failed: (x > 0), function main, file a.c, line 12.',
    '    file a.c, line 4.'
  ])('reads the line from a gdb or assert label in %s', (line) => {
    const expectedLine = line.endsWith('12.') ? 12 : line.endsWith('4.') ? 4 : 3
    expect(extractTerminalFileLinks(line)).toMatchObject([
      { pathText: 'a.c', line: expectedLine, column: null }
    ])
  })

  it.each([
    'Modified file src/main.ts, line 12.',
    'source file src/main.ts, line 12',
    'profile a.c, line 3.'
  ])('does not read a line from prose mentioning a file in %s', (line) => {
    expect(extractTerminalFileLinks(line)).toMatchObject([{ line: null }])
  })
})

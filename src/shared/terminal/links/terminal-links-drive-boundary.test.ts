import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { extractTerminalFileLinkReadings, extractTerminalFileLinks } from './terminal-links'

describe('terminal drive-letter path roots', () => {
  it.each([
    ['见C:\\repo\\a.ts:3', 'C:\\repo\\a.ts', 3],
    // psql prints `psql:<file>:<line>:`; its `l` ends a word, not drive L.
    ['psql:/home/u/scripts/setup.sql:12: ERROR: syntax error', '/home/u/scripts/setup.sql', 12]
  ])('links %s at the file path, not a fake drive letter', (line, pathText, lineNo) => {
    expect(extractTerminalFileLinks(line)).toMatchObject([{ pathText, line: lineNo }])
  })

  it('keeps a drive glued onto a flag as a guess the host settles', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('-IC:\\include\\foo.h')
    expect(links.map((link) => link.pathText)).toEqual(['\\include\\foo.h'])
    expect(guesses.map((link) => link.pathText)).toContain('C:\\include\\foo.h')
  })

  it('grows a spaced path from a drive glued onto a flag', () => {
    const { guesses } = extractTerminalFileLinkReadings('"-IC:\\Program Files\\foo\\a.h"', true)
    expect(guesses.map((link) => link.pathText)).toContain('C:\\Program Files\\foo\\a.h')
  })

  it('grows a psql path across spaces from its separator root', () => {
    const { guesses } = extractTerminalFileLinkReadings('psql:/home/u/my scripts/a.sql:12: ERROR')
    expect(guesses).toContainEqual(
      expect.objectContaining({ pathText: '/home/u/my scripts/a.sql', line: 12 })
    )
  })

  it('does not read a colon path list entry as a word-glued drive', () => {
    const { guesses } = extractTerminalFileLinkReadings('PATH=/usr/bin:/bin')
    expect(guesses.map((link) => link.pathText)).not.toContain('n:/bin')
  })

  it('links the whole drive path an agent hard-wrapped in a list item', async () => {
    const rows = ['- C:\\Users\\dev\\AppData\\Local', '  \\Temp\\shots\\1-home.png', '- next item']
    const terminal = new Terminal({ cols: 30, rows: 3, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(rows.join('\r\n'), resolve))
    const { links } = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 6, y: 1 },
      terminal.cols
    )
    expect(links[0]).toMatchObject({
      pathText: 'C:\\Users\\dev\\AppData\\Local\\Temp\\shots\\1-home.png'
    })
    terminal.dispose()
  })
})

import { expect, it } from 'vitest'
import { kiloComposerShowsNotice, readKiloComposerText } from './opencode-composer'
import type { TerminalCursorContext } from './terminal-composer-draft'

it('recognizes the staged Kilo notice across word wraps and refuses edited drafts and overlays', () => {
  const rows = [' ┃', ' ┃  You have 1 message. Run `orca --', ' ┃  terminal worker`.']
  const rowsBelow = [' ┃', ' ┃  Code  · Auto Free Kilo Gateway']
  const cursor: TerminalCursorContext = {
    rows,
    typedRows: rows,
    promptGlyphBoldRows: [],
    rowsBelow,
    typedRowsBelow: rowsBelow,
    beforeCursor: rows[2],
    afterCursor: '',
    rawAfterCursor: '   ',
    cursorHidden: false,
    cursorViewportRow: 14
  }
  const notice = 'You have 1 message. Run `orca --terminal worker`.'
  expect(kiloComposerShowsNotice(cursor, notice)).toBe(true)
  expect(kiloComposerShowsNotice(cursor, notice.replace('worker', 'other'))).toBe(false)
  expect(kiloComposerShowsNotice({ ...cursor, cursorHidden: true }, notice)).toBe(false)
  const shell = [' ┃', ' ┃  Shell']
  expect(
    kiloComposerShowsNotice({ ...cursor, rowsBelow: shell, typedRowsBelow: shell }, notice)
  ).toBe(false)
  expect(readKiloComposerText(cursor)).toContain('worker')
})

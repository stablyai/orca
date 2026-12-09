import { describe, expect, it } from 'vitest'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'

const COLS = 60

function isHangulSyllable(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code >= 0xac00 && code <= 0xd7a3
}

function makeBufferLine(content: string): TerminalLinkBufferLine {
  const columns: number[] = []
  let text = ''
  let column = 0
  for (const char of content) {
    text += char
    columns.push(column)
    column += isHangulSyllable(char) ? 2 : 1
  }
  while (column < COLS) {
    text += ' '
    columns.push(column)
    column++
  }
  columns.push(column)
  return {
    isWrapped: false,
    length: COLS,
    translateToString: (_trimRight, _startColumn, _endColumn, outColumns) => {
      outColumns?.splice(0, outColumns.length, ...columns)
      return text
    }
  }
}

describe('hard-wrapped terminal file paths', () => {
  it('rebuilds a hard-wrapped path whose folders are not ASCII from either row', () => {
    const path = '/Users/me/문서/보고서/drafts/plan/weekly_review_0412.md'
    const split = path.indexOf('weekly_rev') + 'weekly_rev'.length
    const rows = [
      makeBufferLine(`  ${path.slice(0, split)}`),
      makeBufferLine(`  ${path.slice(split)}`)
    ]
    const buffer = { getLine: (y: number) => rows[y] }

    for (const position of [
      { x: 4, y: 1 },
      { x: 4, y: 2 }
    ]) {
      const { links } = findTerminalFileLinksAtBufferPosition(buffer, position, COLS)
      expect(links.map((link) => link.pathText)).toContain(path)
    }
  })
})

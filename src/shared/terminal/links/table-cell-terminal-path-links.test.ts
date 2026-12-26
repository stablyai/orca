import { describe, expect, it } from 'vitest'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'

function makeBufferLine(text: string): TerminalLinkBufferLine {
  return {
    isWrapped: false,
    length: text.length,
    translateToString: (_trimRight, startColumn = 0, endColumn = text.length, outColumns) => {
      if (outColumns) {
        outColumns.length = 0
        for (let index = startColumn; index <= endColumn; index++) {
          outColumns.push(index)
        }
      }
      return text.slice(startColumn, endColumn)
    }
  }
}

describe('file links wrapped inside a table cell', () => {
  it('joins a path broken across rows of one cell without merging other cells or rows', () => {
    const cellWidth = 'docs/reports/generated-weekly-summary-of-open'.length
    const row = (file: string, about: string): string =>
      `│ ${file.padEnd(cellWidth)} │ ${about.padEnd(30)} │`
    const separator = `├${'─'.repeat(cellWidth + 2)}┼${'─'.repeat(32)}┤`
    const rows = [
      row('docs/reports/generated-weekly-summary-of-open', 'Items still open after review'),
      row('-items.md (draft)', 'and their current owners'),
      separator,
      row('see docs/one.md', 'x'),
      row('and docs/two.md', 'y')
    ].map((text) => makeBufferLine(text))
    const buffer = { getLine: (y: number) => rows[y] }
    const pathsAt = (x: number, y: number): string[] => {
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x, y }, 90)
      return [...links, ...guesses].map((link) => link.pathText)
    }
    const fullPath = 'docs/reports/generated-weekly-summary-of-open-items.md'

    expect(pathsAt(10, 1)).toContain(fullPath)
    expect(pathsAt(6, 2)).toContain(fullPath)
    // Only the path's own cells take the click, not the next cell on the same row.
    expect(pathsAt(60, 1)).not.toContain(fullPath)
    // A row wrapped at a space keeps that space, so sibling paths stay apart.
    expect(pathsAt(8, 4)).toContain('docs/one.md')
    expect([...pathsAt(10, 1), ...pathsAt(8, 4)].join('\n')).not.toMatch(/│|anddocs|md-/)
  })

  it('still reads the next row when many earlier rows share the cell', () => {
    const row = (text: string): string => `│ ${text.padEnd(9)} │ x │`
    const rows = [...Array.from({ length: 19 }, () => row('a')), row('docs/very'), row('-items.md')]
    const lines = rows.map((text) => makeBufferLine(text))
    const buffer = { getLine: (y: number) => lines[y] }
    const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x: 4, y: 20 }, 20)

    expect([...links, ...guesses].map((link) => link.pathText)).toContain('docs/very-items.md')
  })

  it('reads a path of up to twenty rows from either end', () => {
    const row = (text: string): string => `│ ${text.padEnd(9)} │ x │`
    const middle = Array.from({ length: 10 }, () => 'aaaaaaaaa')
    const lines = [row('docs/aaaa'), ...middle.map(row), row('aaaaaa.md')].map((text) =>
      makeBufferLine(text)
    )
    const buffer = { getLine: (y: number) => lines[y] }
    const pathsAt = (y: number): string[] => {
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x: 4, y }, 20)
      return [...links, ...guesses].map((link) => link.pathText)
    }
    const fullPath = `docs/aaaa${middle.join('')}aaaaaa.md`

    expect(pathsAt(1)).toContain(fullPath)
    expect(pathsAt(12)).toContain(fullPath)
  })

  it('also reads the path alone when other text fills the cell before or after it', () => {
    const row = (text: string): string => `│ ${text.padEnd(9)} │ x │`
    const pathsAt = (cells: string[], y: number): string[] => {
      const lines = cells.map((text) => makeBufferLine(row(text)))
      const buffer = { getLine: (lineY: number) => lines[lineY] }
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x: 4, y }, 20)
      return [...links, ...guesses].map((link) => link.pathText)
    }

    expect(pathsAt(['abcdefghi', 'docs/very', '-items.md'], 2)).toContain('docs/very-items.md')
    expect(pathsAt(['docs/very', '-items.md', 'abcdefghi'], 1)).toContain('docs/very-items.md')
  })

  it('reads a cell whose neighbour holds the same wrapped path', () => {
    const lines = ['│ docs/very │ docs/very │', '│ -items.md │ -items.md │'].map(makeBufferLine)
    const buffer = { getLine: (y: number) => lines[y] }
    for (const x of [4, 16]) {
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x, y: 1 }, 25)
      expect([...links, ...guesses].map((link) => link.pathText)).toContain('docs/very-items.md')
    }
  })

  it.each([
    ['│docs/my│x│', '│file.md│x│'],
    ['│ docs/my │ x │', '│ file.md │ x │']
  ])('also keeps the space when a word ends at the cell edge: %s', (...cells) => {
    const lines = cells.map(makeBufferLine)
    const buffer = { getLine: (y: number) => lines[y] }
    const pathsAt = (y: number): string[] => {
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x: 4, y }, 20)
      return [...links, ...guesses].map((link) => link.pathText)
    }
    for (const y of [1, 2]) {
      expect(pathsAt(y)).toEqual(expect.arrayContaining(['docs/my file.md', 'docs/myfile.md']))
    }
  })

  it.each([
    { cells: ['docs/very', 'long-name', '-items.md'], path: 'docs/very long-name-items.md' },
    { cells: ['docs/very', '-long-one', 'items.md'], path: 'docs/very-long-one items.md' },
    {
      cells: ['docs/very', 'long-name', '-of-every', '-items.md'],
      path: 'docs/very long-name-of-every-items.md'
    },
    {
      cells: ['abcdefghi', 'docs/very', 'long-name', '-items.md', 'abcdefghi'],
      path: 'docs/very long-name-items.md',
      pathRows: [2, 3, 4]
    }
  ])('reads a path cut at a space on one full row and mid-word on another: $cells', (example) => {
    const lines = example.cells.map((text) => makeBufferLine(`│${text.padEnd(9)}│x│`))
    const buffer = { getLine: (y: number) => lines[y] }
    for (const y of example.pathRows ?? lines.map((_, index) => index + 1)) {
      const { links, guesses } = findTerminalFileLinksAtBufferPosition(buffer, { x: 4, y }, 20)
      expect(guesses.map((link) => link.pathText)).toContain(example.path)
      // Only a guess, so nothing opens it before the host finds the file.
      expect(links.map((link) => link.pathText)).not.toContain(example.path)
    }
  })
})

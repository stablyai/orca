import { describe, expect, it } from 'vitest'
import { isHardWrappedPathFragment } from './hard-wrapped-terminal-path-fragments'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'

const COLS = 40

function bufferLine(content: string): TerminalLinkBufferLine {
  const columns: number[] = []
  let column = 0
  let text = ''
  for (const ch of content) {
    text += ch
    columns.push(column)
    column += 1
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
    translateToString: (trimRight, start = 0, end = text.length, out) => {
      out?.splice(0, out.length, ...columns.slice(start, end + 1))
      return trimRight ? text.slice(start, end).trimEnd() : text.slice(start, end)
    }
  }
}

function hardWrappedRows(path: string): Record<number, TerminalLinkBufferLine> {
  const padding = '  '
  const width = COLS - padding.length * 2
  return {
    1: bufferLine(`${padding}${path.slice(0, width)}${padding}`),
    2: bufferLine(`${padding}${path.slice(width)}${padding}`)
  }
}

describe('hard-wrapped terminal paths with a # folder name', () => {
  it('keeps a C# folder in one hard-wrapped path', () => {
    expect(isHardWrappedPathFragment('/repo/C#/Program.cs')).toBe(true)
    expect(isHardWrappedPathFragment('/repo/on.tsx#anchor')).toBe(false)
  })

  it('links the whole file path across rows instead of the first row fragment', () => {
    const path = '/very/long/directory/sample/C#/Program.cs'
    const rows = hardWrappedRows(path)
    const plainPath = '/very/long/directory/sample/Program.cs'
    const plainRows = hardWrappedRows(plainPath)

    const readings = findTerminalFileLinksAtBufferPosition(
      { getLine: (y) => rows[y] },
      { x: 6, y: 2 },
      COLS
    )
    const plainReadings = findTerminalFileLinksAtBufferPosition(
      { getLine: (y) => plainRows[y] },
      { x: 6, y: 2 },
      COLS
    )

    expect(plainReadings.links.some((link) => link.pathText === plainPath)).toBe(true)
    expect(readings.links.map((link) => link.pathText)).toContain(path)
  })
})

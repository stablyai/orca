import { expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { rangeForParsedFileLink } from './wrapped-terminal-link-ranges'

it('keeps a hard-wrapped Unicode path and its full-width cell range from either row', async () => {
  const terminal = new Terminal({ cols: 40, rows: 3, allowProposedApi: true })
  try {
    await new Promise<void>((resolve) =>
      terminal.write('label (/tmp/产物/final-\r\n  文档(1).html)', resolve)
    )
    for (const position of [
      { x: 9, y: 1 },
      { x: 3, y: 2 }
    ]) {
      const { links } = findTerminalFileLinksAtBufferPosition(
        terminal.buffer.active,
        position,
        terminal.cols
      )
      const link = links[0]
      expect(link?.pathText).toBe('/tmp/产物/final-文档(1).html')
      expect(rangeForParsedFileLink(link.logicalLine, link.startIndex, link.endIndex)).toEqual({
        start: { x: 8, y: 1 },
        end: { x: 14, y: 2 }
      })
    }
  } finally {
    terminal.dispose()
  }
})

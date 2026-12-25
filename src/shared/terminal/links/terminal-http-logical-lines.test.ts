import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import {
  findSoftWrappedTerminalHttpLinkAtBufferPosition,
  findTerminalFileLinksAtBufferPosition,
  findTerminalHttpLinkAtBufferPosition
} from './terminal-link-buffer-hit-testing'
import { buildTerminalHttpLogicalLines } from './terminal-http-logical-lines'

describe('terminal HTTP logical lines', () => {
  it('keeps a soft-wrapped URL whole when a wide glyph moves to the next row', async () => {
    const terminal = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) => terminal.write('https://x.co/aaaaaa界界界界', resolve))
      const expectedUrl = 'https://x.co/aaaaaa%E7%95%8C%E7%95%8C%E7%95%8C%E7%95%8C'
      expect(
        findTerminalHttpLinkAtBufferPosition(terminal.buffer.active, { x: 1, y: 1 }, terminal.cols)
      ).toBe(expectedUrl)
      expect(
        findTerminalHttpLinkAtBufferPosition(terminal.buffer.active, { x: 1, y: 2 }, terminal.cols)
      ).toBe(expectedUrl)
      expect(
        findSoftWrappedTerminalHttpLinkAtBufferPosition(
          terminal.buffer.active,
          { x: 1, y: 2 },
          terminal.cols
        )
      ).toBe(expectedUrl)
      expect(buildTerminalHttpLogicalLines(terminal.buffer.active, 1)[0]?.text).toContain(
        'https://x.co/aaaaaa界界界界'
      )
    } finally {
      terminal.dispose()
    }
  })

  it('trims wide-glyph wrap padding consistently for soft-wrapped file-link guards', async () => {
    const terminal = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) =>
        terminal.write('https://a.com/aaaa;中文/guide.md', resolve)
      )
      const { links } = findTerminalFileLinksAtBufferPosition(
        terminal.buffer.active,
        { x: 1, y: 2 },
        terminal.cols
      )
      expect(
        links.some(
          (link) =>
            link.pathText === '中文/guide.md' && link.logicalLine.text[link.startIndex - 1] === ';'
        )
      ).toBe(true)
      expect(
        findSoftWrappedTerminalHttpLinkAtBufferPosition(
          terminal.buffer.active,
          { x: 1, y: 2 },
          terminal.cols
        )
      ).toBe('https://a.com/aaaa;%E4%B8%AD%E6%96%87/guide.md')
    } finally {
      terminal.dispose()
    }
  })

  it('keeps an erased last cell as a gap between the URL and the next word', async () => {
    const terminal = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) =>
        terminal.write('https://x.co/aaaaaa suffix\x1b[1;20H\x1b[X', resolve)
      )
      expect(
        findTerminalHttpLinkAtBufferPosition(terminal.buffer.active, { x: 1, y: 1 }, terminal.cols)
      ).toBe('https://x.co/aaaaaa')
    } finally {
      terminal.dispose()
    }
  })
})

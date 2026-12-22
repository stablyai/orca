import { expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'

it('opens a soft-wrapped traceback at the line printed after the path', async () => {
  const terminal = new Terminal({ cols: 80, rows: 4, allowProposedApi: true })
  try {
    const line =
      '  File "/home/dev/proj/src/shared/terminal/links/terminal-file-link-line-suffix.ts", line 339, in create'
    await new Promise<void>((resolve) => terminal.write(line, resolve))
    const { links } = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 10, y: 1 },
      terminal.cols
    )
    const path = '/home/dev/proj/src/shared/terminal/links/terminal-file-link-line-suffix.ts'
    expect(links.find((link) => link.pathText === path)).toMatchObject({ line: 339, column: null })
  } finally {
    terminal.dispose()
  }
})

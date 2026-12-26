import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { describe, expect, it } from 'vitest'
import { activateOrcaTerminalUnicodeProvider } from './terminal-unicode-provider'

describe('activateOrcaTerminalUnicodeProvider', () => {
  it('advances two cells for emoji added after Unicode 11, up to Unicode 15.1', async () => {
    const terminal = new Terminal({ cols: 80, rows: 2, allowProposedApi: true })
    terminal.loadAddon(new Unicode11Addon())
    activateOrcaTerminalUnicodeProvider(terminal)

    // Two cells each: U+1FAE8 with VS16, U+1F90C, U+1FAB6, U+1F600. One cell: U+1FAE9 (Unicode 16).
    await new Promise<void>((resolve) =>
      terminal.write('X\u{1FAE8}\u{FE0F}\u{1F90C}\u{1FAB6}\u{1F600}\u{1FAE9}', resolve)
    )

    expect(terminal.buffer.active.cursorX).toBe(10)
    terminal.dispose()
  })
})

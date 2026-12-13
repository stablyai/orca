import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { describe, expect, it } from 'vitest'
import { activateOrcaTerminalUnicodeProvider } from './terminal-unicode-provider'

describe('activateOrcaTerminalUnicodeProvider', () => {
  it('advances two cells for emoji added after Unicode 11', async () => {
    const terminal = new Terminal({ cols: 80, rows: 2, allowProposedApi: true })
    terminal.loadAddon(new Unicode11Addon())
    activateOrcaTerminalUnicodeProvider(terminal)

    // U+1FAE8 (Unicode 15) with VS16, U+1F90C (13) and U+1FAB6 (13) beside U+1F600, which Unicode 11 already measures wide.
    await new Promise<void>((resolve) =>
      terminal.write('X\u{1FAE8}\u{FE0F}\u{1F90C}\u{1FAB6}\u{1F600}Y', resolve)
    )

    expect(terminal.buffer.active.cursorX).toBe(10)
    terminal.dispose()
  })
})

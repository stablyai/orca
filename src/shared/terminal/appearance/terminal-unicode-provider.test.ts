import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { describe, expect, it } from 'vitest'
import { activateOrcaTerminalUnicodeProvider } from './terminal-unicode-provider'

function cursorColumnAfter(text: string): Promise<number> {
  const terminal = new Terminal({ cols: 40, rows: 4, allowProposedApi: true })
  terminal.loadAddon(new Unicode11Addon())
  activateOrcaTerminalUnicodeProvider(terminal)
  return new Promise((resolve) => {
    terminal.write(text, () => {
      resolve(terminal.buffer.active.cursorX)
      terminal.dispose()
    })
  })
}

describe('activateOrcaTerminalUnicodeProvider', () => {
  it('advances post-Unicode-11 emoji by two cells', async () => {
    expect(await cursorColumnAfter('\u{1FAE8} Shake')).toBe(8)
  })
})

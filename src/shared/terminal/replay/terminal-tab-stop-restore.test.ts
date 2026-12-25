import { describe, expect, it } from 'vitest'
import { serializeWithAbsoluteCursor } from './terminal-serialize-absolute-cursor'
import {
  buildParityMainBufferSnapshot,
  createRendererParityTerminal,
  cursorPosition,
  SNAPSHOT_REPLAY_PREAMBLE_ALT,
  SNAPSHOT_REPLAY_PREAMBLE_NORMAL,
  visibleRows,
  writeToTerminal,
  type ParityTerminal
} from './testing/terminal-restore-parity-fixture'

// Clear every stop, then set one every 4 columns, as `tabs -4` does.
const TABS_EVERY_4 = `\x1b[3g${[1, 5, 9, 13, 17].map((col) => `\x1b[1;${col}H\x1bH`).join('')}`

async function restoreInto(
  source: ParityTerminal,
  restored = createRendererParityTerminal({ cols: 20, rows: 5 })
): Promise<ParityTerminal> {
  const snapshot = buildParityMainBufferSnapshot(source, 1)
  await writeToTerminal(
    restored.terminal,
    snapshot.alternateScreen
      ? `${snapshot.scrollbackAnsi ?? ''}${SNAPSHOT_REPLAY_PREAMBLE_ALT}${snapshot.data}`
      : `${SNAPSHOT_REPLAY_PREAMBLE_NORMAL}${snapshot.data}`
  )
  return restored
}

describe('snapshot restore keeps custom tab stops', () => {
  it.each([
    ['the shell screen', `${TABS_EVERY_4}\x1b[2;3H$ `],
    ['an alternate-screen TUI', `\x1b[?1049h${TABS_EVERY_4}\x1b[2;3H$ `]
  ])('lines up tabbed output on %s like before the restore', async (_screen, setup) => {
    const source = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(source.terminal, setup)
    const restored = await restoreInto(source)

    for (const target of [source, restored]) {
      await writeToTerminal(target.terminal, 'a\tb\tc')
    }

    expect(visibleRows(restored.terminal)).toEqual(visibleRows(source.terminal))
    expect(visibleRows(source.terminal)[1]).toBe('  $ a   b   c')
    expect(cursorPosition(restored.terminal)).toEqual(cursorPosition(source.terminal))
  })

  it('puts default stops back when a pane that had custom stops replays a default snapshot', async () => {
    const pane = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(pane.terminal, TABS_EVERY_4)
    const source = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(source.terminal, '\x1b[2;3H$ ')
    const restored = await restoreInto(source, pane)

    for (const target of [source, restored]) {
      await writeToTerminal(target.terminal, 'a\tb\tc')
    }

    expect(visibleRows(restored.terminal)).toEqual(visibleRows(source.terminal))
    expect(visibleRows(source.terminal)[1]).toBe('  $ a   b       c')
  })
  it('leaves a wider pane its own tab stops when a saved layout replays', async () => {
    const source = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(source.terminal, '$ ')
    const saved = serializeWithAbsoluteCursor(
      source.serializeAddon,
      source.terminal,
      undefined,
      null,
      { replaysAtCaptureWidth: false, flattenOutput: true }
    )
    const wider = createRendererParityTerminal({ cols: 40, rows: 5 })
    await writeToTerminal(wider.terminal, `${saved}\x1b[1;25Ha\tb`)

    expect(visibleRows(wider.terminal)[0]).toBe('$                       a       b')
  })
})

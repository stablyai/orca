import { describe, expect, it } from 'vitest'
import { formatBotWorkerSummary, type BotWorkerSummary } from './bot-work-list'

const now = new Date(2026, 10, 29, 20, 7).getTime()
const clock = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

function line(progressUpdatedAt: number | null, idle: boolean): string {
  const item: BotWorkerSummary = {
    id: 'row_1',
    title: 'Fix the dock',
    agent: 'claude',
    state: 'working',
    idle,
    progressNote: 'running checks',
    progressUpdatedAt,
    dispatchId: 'ctx_1',
    workspace: null,
    server: null,
    pr: null,
    startedAt: null,
    source: { source: 'app', title: null }
  }
  return formatBotWorkerSummary(item, now)
}

describe('bot work list progress note', () => {
  it('always labels the note with when it was written, so a note from a previous turn never reads as current', () => {
    // Written by the previous turn a minute ago, while the next turn now works.
    const previousTurn = now - 60_000
    expect(line(previousTurn, false)).toContain(
      ` · running checks (note from ${clock(previousTurn)}, 1m ago) · `
    )
    const old = new Date(2026, 10, 29, 8, 13).getTime()
    expect(line(old, true)).toContain(` · running checks (note from ${clock(old)}, 11h ago) · `)
    // An older host sent no time.
    expect(line(null, false)).toContain(' · running checks (earlier note) · ')
  })

  it('prints the live GUI label of the worker or an explicit none', () => {
    const withLabel: BotWorkerSummary = {
      id: 'row_1',
      title: 'Fix the dock',
      guiLabel: 'Fix login',
      guiTarget: { kind: 'terminal', handle: 'term_1' },
      agent: 'claude',
      state: 'working',
      idle: false,
      progressNote: null,
      progressUpdatedAt: null,
      dispatchId: 'ctx_1',
      workspace: null,
      server: null,
      pr: null,
      startedAt: null,
      source: { source: 'app', title: null }
    }
    expect(formatBotWorkerSummary(withLabel, now)).toContain(' · guiLabel:Fix login · ')
    expect(formatBotWorkerSummary({ ...withLabel, guiLabel: null }, now)).toContain(
      ' · guiLabel:none · '
    )
    expect(formatBotWorkerSummary({ ...withLabel, guiLabel: undefined }, now)).toContain(
      ' · guiLabel:none · '
    )
  })

  it('keeps the raw label in the item and escapes terminal control characters in text output', () => {
    const item: BotWorkerSummary = {
      id: 'row_1',
      title: 'Fix the dock',
      guiLabel: 'Fix \u001b[2J login\nnext',
      agent: 'claude',
      state: 'working',
      dispatchId: 'ctx_1',
      workspace: null,
      server: null,
      pr: null,
      startedAt: null,
      source: { source: 'app', title: null }
    }
    expect(item.guiLabel).toBe('Fix \u001b[2J login\nnext')
    const line = formatBotWorkerSummary(item, now)
    expect(line).toContain(' · guiLabel:Fix \\x1b[2J login\\x0anext · ')
    expect(line).not.toContain('\u001b')
  })
})

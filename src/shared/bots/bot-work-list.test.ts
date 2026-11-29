import { describe, expect, it } from 'vitest'
import { formatBotWorkerSummary, type BotWorkerSummary } from './bot-work-list'

const now = Date.parse('2026-11-29T20:07:00Z')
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
  it('labels an old note with its age, idle or mid-turn, and leaves a fresh mid-turn note plain', () => {
    const old = Date.parse('2026-11-29T08:13:00Z')
    const aged = `running checks (note from ${clock(old)}, 11h ago)`
    expect(line(old, true)).toContain(` · ${aged} · `)
    expect(line(old, false)).toContain(` · ${aged} · `)
    expect(line(now - 60_000, false)).toContain(' · running checks · ')
    // An older host sent no time: its age can't be proved, even mid-turn.
    expect(line(null, false)).toContain(' · running checks (earlier note) · ')
  })
})

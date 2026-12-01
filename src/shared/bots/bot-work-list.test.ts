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
})

const worker = (fields: Partial<BotWorkerSummary>): BotWorkerSummary => ({
  id: 'w1',
  title: 'Fix login',
  agent: null,
  state: 'working',
  dispatchId: 'd1',
  workspace: null,
  server: null,
  pr: null,
  startedAt: null,
  source: { source: 'app', title: null },
  ...fields
})

describe('formatBotWorkerSummary', () => {
  it('says where a worker runs: its workspace, and its paired server after "on"', () => {
    const where = (fields: Partial<BotWorkerSummary>) =>
      formatBotWorkerSummary(worker(fields), 0).split(' · ')[2]
    expect(where({ workspace: 'login-fix' })).toBe('login-fix')
    expect(where({ server: 'build-box' })).toBe('on build-box')
    expect(where({ workspace: 'login-fix', server: 'build-box' })).toBe('login-fix on build-box')
  })
})

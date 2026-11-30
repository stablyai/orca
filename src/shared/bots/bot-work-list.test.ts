import { describe, expect, it } from 'vitest'
import { formatBotWorkerSummary, type BotWorkerSummary } from './bot-work-list'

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

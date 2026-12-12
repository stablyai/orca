import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { AgentSessionUsageLimitContinue } from '../agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import { usageLimitStopOf } from './bot-usage-limit-stop'
import { hostUsageLimitStops, type UsageLimitStopFeed } from './host-usage-limit-stops'

const cut = { turnItemId: 'original', resetsAt: 5_000 } as const

it('retires only an explicitly cancelled cut whose host proved the queue empty', () => {
  const read = (facts: AgentSessionUsageLimitContinue) =>
    usageLimitStopOf({ usageLimitContinue: facts }, 1_000)

  expect(read({ ...cut, state: 'cancelled', cancelledQueueEmpty: true })).toBeNull()
  expect(read({ ...cut, state: 'cancelled' })).toEqual({ at: 5_000, auto: false })
  for (const state of ['off', 'failed', 'scheduled'] as const) {
    expect(read({ ...cut, turnItemId: 'new', state })).toEqual({
      at: 5_000,
      auto: state === 'scheduled'
    })
  }
})

it('refreshes a cancelled session when its queue changes, preserving independent and later cuts', () => {
  const sessions = new Map<string, AgentSessionStatusSummary>()
  let publish: Parameters<UsageLimitStopFeed['subscribe']>[0] = () => {}
  const index = hostUsageLimitStops({
    getSnapshot: () => sessions,
    subscribe: (listener) => {
      publish = listener
      return () => {}
    }
  })
  const unsubscribe = index.subscribe(() => {})
  const status = (id: string, facts: AgentSessionUsageLimitContinue): void => {
    sessions.set(id, {
      sessionId: id,
      workspaceId: 'workspace',
      agent: 'claude',
      latestPrompt: '',
      status: 'idle',
      updatedAt: 1,
      usageLimitContinue: facts
    })
    publish(new Set([id]))
  }
  const visible = () => index.stopsAt(1_000).map((s) => s.sessionId)
  try {
    status('a', { ...cut, state: 'cancelled', cancelledQueueEmpty: true })
    status('b', { ...cut, state: 'scheduled' })
    expect(visible()).toEqual(['b'])
    status('a', { ...cut, state: 'cancelled' })
    expect(visible()).toEqual(['a', 'b'])
    status('a', { ...cut, state: 'cancelled', cancelledQueueEmpty: true })
    expect(visible()).toEqual(['b'])
    publish(null)
    expect(visible()).toEqual(['b'])
    status('a', { ...cut, turnItemId: 'next', state: 'failed' })
    expect(visible()).toEqual(['a', 'b'])
  } finally {
    unsubscribe()
  }
})

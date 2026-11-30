import { describe, expect, it } from 'vitest'
import type { BotChatTreeWorker } from './bot-chat-tree'
import type { BotChatTreeDispatch, BotChatTreePlaced } from './bot-chat-tree-model'
import { mergeShownFinished, retriedFailures, type BotTaskAttempts } from './bot-chat-tree-shown'

function row(key: string, patch: Partial<BotChatTreeWorker>): BotChatTreeWorker {
  return { key, title: key, state: 'done', startedAt: 0, ...patch }
}

const failed = (id: string, patch: Partial<BotChatTreeDispatch> = {}): BotChatTreePlaced => ({
  chatId: 'chat',
  dispatch: {
    id,
    chatId: 'chat',
    settled: true,
    failed: true,
    at: 100,
    worktreeId: null,
    taskId: 't1',
    ...patch
  }
})

const task = (attempts: BotTaskAttempts): Map<string, BotTaskAttempts> =>
  new Map([['t1', attempts]])
const local = (...ids: string[]) => ids.map((id) => ({ id }))
const retired = (...args: Parameters<typeof retriedFailures>) => [...retriedFailures(...args)]

describe('retriedFailures', () => {
  it('retires failures a newer local attempt replaced, keeping the newest', () => {
    const attempts = task({ placement: null, local: local('a', 'b') })
    expect(retired([failed('a'), failed('b')], attempts)).toEqual(['a'])
  })

  it("retires a local failure once a server's attempt holds the Task", () => {
    const attempts = task({ placement: { dispatchId: 'remote' }, local: local('a') })
    expect(retired([failed('a')], attempts)).toEqual(['a'])
  })

  it("retires a server's failure once a local start retired its placement", () => {
    const remote = failed('remote', { serverEnvironmentId: 'env' })
    expect(retired([remote], task({ placement: null, local: local('a') }))).toEqual(['remote'])
    // Still placed, or placed again with no attempt yet: nothing newer is known.
    expect(retired([remote], task({ placement: { dispatchId: 'remote' }, local: [] }))).toEqual([])
    expect(retired([remote], task({ placement: { dispatchId: null }, local: local('a') }))).toEqual(
      []
    )
  })

  it('skips hidden attempts: the newest shown attempt speaks for the Task', () => {
    const attempts = task({ placement: null, local: local('a', 'b', 'c') })
    const hidden = (attempt: { id: string }) => attempt.id === 'c'
    expect(retired([failed('a'), failed('b')], attempts, hidden)).toEqual(['a'])
    expect(
      retired([failed('a')], task({ placement: null, local: local('a', 'c') }), hidden)
    ).toEqual([])
  })

  it('keeps a failure whose Task is unknown', () => {
    const attempts = task({ placement: null, local: local('a', 'b') })
    expect(retired([failed('a', { taskId: undefined })], attempts)).toEqual([])
    expect(retired([failed('a')], new Map())).toEqual([])
  })
})

describe('mergeShownFinished', () => {
  const stale = row('worker:a', { state: 'failed', startedAt: 10, settledAt: 20 })
  const older = row('worker:b', { startedAt: 1, settledAt: 2 })

  it('drops a row read on an earlier page once the host retires it', () => {
    expect(
      mergeShownFinished([], [stale, older], new Set(), ['worker:a']).map((w) => w.key)
    ).toEqual(['worker:b'])
  })

  it('keeps earlier pages otherwise, and drops rows running again', () => {
    expect(mergeShownFinished([], [stale, older]).map((w) => w.key)).toEqual([
      'worker:a',
      'worker:b'
    ])
    expect(mergeShownFinished([], [stale, older], new Set(['worker:a'])).map((w) => w.key)).toEqual(
      ['worker:b']
    )
  })
})

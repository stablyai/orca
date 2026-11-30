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

const task = (local: BotTaskAttempts['local']): Map<string, BotTaskAttempts> =>
  new Map([['t1', { local }]])
const retired = (...args: Parameters<typeof retriedFailures>) => [...retriedFailures(...args)]
const server = (id: string) => failed(id, { serverEnvironmentId: 'env' })

describe('retriedFailures', () => {
  it('orders local attempts by write order', () => {
    const attempts = task([
      { id: 'a', seq: 1 },
      { id: 'b', seq: 2 }
    ])
    expect(retired([failed('a'), failed('b')], attempts)).toEqual(['a'])
  })

  it("puts a local retry of a server's attempt, and what follows it, after that attempt", () => {
    const attempts = task([
      { id: 'x', seq: 1 },
      { id: 'a', seq: 2, retryOf: 'r' },
      { id: 'b', seq: 3 }
    ])
    expect(retired([server('r')], attempts)).toEqual(['r'])
    // Hidden retries speak for nothing; a later shown one still does.
    expect(retired([server('r')], attempts, (attempt) => attempt.id === 'a')).toEqual(['r'])
    expect(retired([server('r')], attempts, (attempt) => attempt.id !== 'x')).toEqual([])
  })

  it('keeps a failure with no recorded order: a fresh start, a server attempt, an unknown Task', () => {
    const attempts = task([{ id: 'a', seq: 1 }])
    expect(retired([server('r')], attempts)).toEqual([])
    expect(retired([failed('a')], attempts)).toEqual([])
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

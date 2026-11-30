import { describe, expect, it } from 'vitest'
import type { BotChatTreeWorker } from './bot-chat-tree'
import type { BotChatTreeDispatch, BotChatTreePlaced } from './bot-chat-tree-model'
import { mergeShownFinished, retriedFailures, type BotTaskAttempt } from './bot-chat-tree-shown'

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

const task = (...attempts: BotTaskAttempt[]) => new Map([['t1', attempts]])
const local = (id: string, seq: number, createdAt = 1000): BotTaskAttempt => ({
  id,
  seq,
  createdAt
})
const remote = (id: string, createdAt: number | null): BotTaskAttempt => ({ id, createdAt })
const retired = (...args: Parameters<typeof retriedFailures>) => [...retriedFailures(...args)]

describe('retriedFailures', () => {
  it('orders local attempts by write order, even made in the same second', () => {
    const attempts = task(local('a', 1), local('b', 2))
    expect(retired([failed('a'), failed('b')], attempts)).toEqual(['a'])
  })

  it("orders a server's attempts by strictly later creation; a tie or unknown retires nothing", () => {
    const placed = [failed('r', { serverEnvironmentId: 'env' })]
    expect(retired(placed, task(remote('r', 1000), local('a', 1, 2000)))).toEqual(['r'])
    expect(retired(placed, task(remote('r', 1000), local('a', 1, 1000)))).toEqual([])
    expect(retired(placed, task(remote('r', 1000), local('a', 1, 500)))).toEqual([])
    expect(retired(placed, task(remote('r', null), local('a', 1, 2000)))).toEqual([])
    expect(retired([failed('a')], task(local('a', 1, 1000), remote('r', 2000)))).toEqual(['a'])
  })

  it('skips hidden attempts: only a newer shown one retires a failure', () => {
    const attempts = task(local('a', 1), local('b', 2), local('c', 3))
    const hidden = (attempt: { id: string }) => attempt.id === 'c'
    expect(retired([failed('a'), failed('b')], attempts, hidden)).toEqual(['a'])
  })

  it('keeps a failure whose Task or record is unknown', () => {
    const attempts = task(local('a', 1), local('b', 2))
    expect(retired([failed('a', { taskId: undefined })], attempts)).toEqual([])
    expect(retired([failed('x')], attempts)).toEqual([])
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

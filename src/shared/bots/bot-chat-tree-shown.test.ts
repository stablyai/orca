import { describe, expect, it } from 'vitest'
import type { BotChatTreeWorker } from './bot-chat-tree'
import type { BotChatTreeDispatch, BotChatTreePlaced } from './bot-chat-tree-model'
import { mergeShownFinished, retriedFailures } from './bot-chat-tree-shown'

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

describe('retriedFailures', () => {
  it('retires a failure a newer local attempt replaced, keeping the newest one', () => {
    const latest = new Map([['t1', { placed: null, local: { id: 'b', createdAt: 50 } }]])
    expect([...retriedFailures([failed('a'), failed('b')], latest)]).toEqual(['a'])
  })

  it("retires a local failure a server's attempt replaced", () => {
    const latest = new Map([['t1', { placed: 'remote', local: { id: 'a', createdAt: 50 } }]])
    expect([...retriedFailures([failed('a')], latest)]).toEqual(['a'])
  })

  it("keeps a server's failure unless a local start came strictly after it", () => {
    const remote = failed('remote', { serverEnvironmentId: 'env', at: 100 })
    const tie = new Map([['t1', { placed: null, local: { id: 'a', createdAt: 100 } }]])
    const later = new Map([['t1', { placed: null, local: { id: 'a', createdAt: 101 } }]])
    expect([...retriedFailures([remote], tie)]).toEqual([])
    expect([...retriedFailures([remote], later)]).toEqual(['remote'])
  })

  it('keeps a failure whose newer attempt is hidden, or whose Task is unknown', () => {
    const latest = new Map([['t1', { placed: null, local: { id: 'b', createdAt: 50 } }]])
    expect([...retriedFailures([failed('a')], latest, new Set(['b']))]).toEqual([])
    expect([...retriedFailures([failed('a', { taskId: undefined })], latest)]).toEqual([])
    expect([...retriedFailures([failed('a')], new Map())]).toEqual([])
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

import { describe, expect, it } from 'vitest'
import type { BotChatTreeWorker } from './bot-chat-tree'
import { mergeShownFinished } from './bot-chat-tree-shown'

function row(key: string, patch: Partial<BotChatTreeWorker>): BotChatTreeWorker {
  return { key, title: key, state: 'done', startedAt: 0, ...patch }
}

describe('mergeShownFinished: a retried failure on a page read earlier', () => {
  const failed = row('worker:a', { state: 'failed', startedAt: 10, settledAt: 20, taskId: 't1' })
  const older = row('worker:b', { startedAt: 1, settledAt: 2, taskId: 't2' })

  it('drops it while the retry runs', () => {
    const retry = row('worker:c', { state: 'running', startedAt: 30, taskId: 't1' })
    expect(mergeShownFinished([], [failed, older], [retry]).map((w) => w.key)).toEqual(['worker:b'])
  })

  it('drops it once the retry finished', () => {
    const retry = row('worker:c', { startedAt: 30, settledAt: 40, taskId: 't1' })
    expect(mergeShownFinished([retry], [failed, older], []).map((w) => w.key)).toEqual([
      'worker:c',
      'worker:b'
    ])
  })

  it('keeps it when nothing retried its Task', () => {
    const other = row('worker:c', { state: 'running', startedAt: 30, taskId: 't3' })
    expect(mergeShownFinished([], [failed, older], [other]).map((w) => w.key)).toEqual([
      'worker:a',
      'worker:b'
    ])
  })
})

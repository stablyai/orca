import { describe, expect, it } from 'vitest'
import {
  emptyBotItemIntentQueue,
  enqueueBotItemMarks,
  enqueueBotItemReadAll,
  hasQueuedBotItemEdit,
  mayResendBotItemReadAll,
  nextBotItemIntent,
  settleBotItemIntent
} from './bot-item-intent-queue'

const token = Symbol('readAll')

describe('bot item intent queue', () => {
  it('merges unsent edits into one entry carrying the newest seq, never into one on its way', () => {
    const queue = emptyBotItemIntentQueue<string>()
    enqueueBotItemMarks(queue, 1, { a: { seen: 3 } }, false)
    enqueueBotItemMarks(queue, 2, { b: { seen: 4 } }, false)
    expect(queue.entries).toEqual([
      { kind: 'marks', seq: 2, marks: { a: { seen: 3 }, b: { seen: 4 } }, sent: false }
    ])
    nextBotItemIntent(queue)!.sent = true
    enqueueBotItemMarks(queue, 3, { a: null }, false)
    expect(queue.entries.map((entry) => entry.seq)).toEqual([2, 3])
    expect(nextBotItemIntent(queue)).toBeNull()
  })

  it('Mark all read drops what it covers from unsent edits, keeping clears, deletes and newer events', () => {
    const queue = emptyBotItemIntentQueue<string>()
    enqueueBotItemMarks(
      queue,
      1,
      {
        read: { seen: 5 },
        unread: { seen: 5, unread: 5 },
        newer: { seen: 12, unread: 12 },
        cleared: { seen: 4, cleared: 4 },
        gone: null
      },
      true
    )
    enqueueBotItemReadAll(queue, 2, 10, token, 'job')
    expect(queue.entries).toEqual([
      {
        kind: 'marks',
        seq: 1,
        marks: { newer: { seen: 12, unread: 12 }, cleared: { cleared: 4 }, gone: null },
        sent: false
      },
      { kind: 'readAll', seq: 2, token, through: 10, sent: false, readAll: 'job' }
    ])
  })

  it('Mark all read leaves an edit already on its way, and an edit left empty goes away', () => {
    const queue = emptyBotItemIntentQueue<string>()
    enqueueBotItemMarks(queue, 1, { a: { seen: 3 } }, false)
    nextBotItemIntent(queue)!.sent = true
    enqueueBotItemMarks(queue, 2, { b: { seen: 4 } }, false)
    enqueueBotItemReadAll(queue, 3, 10, token, 'job')
    expect(queue.entries.map((entry) => [entry.kind, entry.seq])).toEqual([
      ['marks', 1],
      ['readAll', 3]
    ])
  })

  it('an edit after a Mark all read queues behind it; an Unread after the click stops its resend', () => {
    const queue = emptyBotItemIntentQueue<string>()
    enqueueBotItemMarks(queue, 1, { a: { seen: 3, unread: 3 } }, true)
    enqueueBotItemReadAll(queue, 2, 10, token, 'job')
    const readAll = queue.entries.at(-1)!
    if (readAll.kind !== 'readAll') {
      throw new Error('expected the Mark all read last')
    }
    // An Unread before the click does not stop it.
    expect(mayResendBotItemReadAll(queue, readAll)).toBe(true)
    enqueueBotItemMarks(queue, 3, { b: { seen: 4 } }, false)
    expect(mayResendBotItemReadAll(queue, readAll)).toBe(true)
    expect(hasQueuedBotItemEdit(queue, 'b')).toBe(true)
    enqueueBotItemMarks(queue, 4, { c: { seen: 5, unread: 5 } }, true)
    expect(mayResendBotItemReadAll(queue, readAll)).toBe(false)
    expect(queue.entries.map((entry) => [entry.kind, entry.seq])).toEqual([
      ['readAll', 2],
      ['marks', 4]
    ])
    settleBotItemIntent(queue, readAll)
    expect(nextBotItemIntent(queue)).toMatchObject({ kind: 'marks', seq: 4 })
  })
})

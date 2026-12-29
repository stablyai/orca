import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemEvent } from './bot-items'
import {
  acceptedItemAnswer,
  BotItemCommentMayHaveArrived,
  createBotItemPendingCommentsHook,
  type BotItemPendingCommentDelivery,
  type BotItemPendingComments
} from './bot-item-pending-comments'
import { botItemPendingCommentNotice } from './bot-item-pending-comment-row'
import { rereadBotItemViews } from './bot-item-view-rereads'

const readPendingComments = createBotItemPendingCommentsHook({
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, read) => read()
})

function delivery(
  key: string,
  overrides: Partial<BotItemPendingCommentDelivery> = {}
): BotItemPendingCommentDelivery {
  return {
    post: async () => ({ eventId: 'e5' }),
    failed: () => {},
    returnText: () => {},
    refresh: () => rereadBotItemViews(key),
    requestIds: true,
    questionIds: true,
    plain: true,
    ...overrides
  }
}

afterEach(() => vi.useRealTimers())

function firstPending({ shown: [entry] }: BotItemPendingComments) {
  assert(entry, 'Expected a pending comment')
  return entry
}

it('retries a failed send from a new deadline with its original comment time and request ID', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(10_000)
  const key = 'retry'
  let refused = true
  const sender = delivery(key, {
    post: async () => {
      if (refused) {
        throw new BotItemCommentMayHaveArrived('connection lost')
      }
      return { eventId: 'e5' }
    }
  })
  const pending = (events: BotItemEvent[] = []) => readPendingComments(key, events, sender)
  pending().send('Yes', [], 'e2', 'e2')
  const first = firstPending(pending())
  expect(botItemPendingCommentNotice(first)).toEqual({ kind: 'sending', showAt: 11_000 })
  expect(first.requestId).toEqual(expect.any(String))

  await setImmediate()
  expect(botItemPendingCommentNotice(firstPending(pending()))).toEqual({
    kind: 'failure',
    canRetry: true
  })

  refused = false
  vi.setSystemTime(60_000)
  pending().retry(first.event.id)
  const retry = firstPending(pending())
  expect(botItemPendingCommentNotice(retry)).toEqual({ kind: 'sending', showAt: 61_000 })
  expect(retry.event.at).toBe(10_000)
  expect(retry.requestId).toBe(first.requestId)

  await setImmediate()
  const accepted = firstPending(pending())
  expect(accepted.eventId).toBe('e5')
  expect(botItemPendingCommentNotice(accepted)).toBeNull()
  expect(pending([{ ...first.event, id: 'e5' }]).shown).toEqual([])
})

it('leaves an ambiguous send without a request ID ineligible for retry', async () => {
  const key = 'no-request-id'
  const sender = delivery(key, {
    requestIds: false,
    post: async () => {
      throw new BotItemCommentMayHaveArrived('connection lost')
    }
  })
  const pending = () => readPendingComments(key, [], sender)
  pending().send('Yes', [], 'e2', 'e2')
  await setImmediate()

  const failed = firstPending(pending())
  expect(botItemPendingCommentNotice(failed)).toEqual({ kind: 'failure', canRetry: false })
  pending().retry(failed.event.id)
  expect(botItemPendingCommentNotice(firstPending(pending()))).toEqual({
    kind: 'failure',
    canRetry: false
  })
  pending().discard(failed.event.id)
  expect(pending().shown).toEqual([])
})

it('prepares staged uploads before posting and preserves FIFO order across rapid sends', async () => {
  const key = 'upload-fifo'
  const firstPrepare = Promise.withResolvers<{ text: string; paths: readonly string[] }>()
  const released: string[] = []
  const posted: { text: string; paths: readonly string[] }[] = []
  const sender = delivery(key, {
    prepareAttachments: (entry) =>
      entry.paths.length > 0
        ? {
            prepare: () => firstPrepare.promise,
            release: () => released.push(entry.event.id)
          }
        : null,
    post: async (entry) => {
      posted.push({ text: String(entry.event.data.text), paths: entry.paths })
      return { eventId: `e${posted.length + 10}` }
    }
  })
  const pending = () => readPendingComments(key, [], sender)

  pending().send('See [Image #1]', ['/local/shot.png'], 'e2')
  pending().send('Follow-up', [], 'e2')

  const [first, second] = pending().shown
  expect(botItemPendingCommentNotice(first!)).toEqual({ kind: 'uploading' })
  expect(botItemPendingCommentNotice(second!)?.kind).toBe('sending')
  expect(posted).toEqual([])

  firstPrepare.resolve({ text: 'See [Image #1]', paths: ['/remote/shot.png'] })
  await setImmediate()
  await setImmediate()

  expect(posted).toEqual([
    { text: 'See [Image #1]', paths: ['/remote/shot.png'] },
    { text: 'Follow-up', paths: [] }
  ])
  expect(released).toEqual([first!.event.id])
  expect(pending().shown[0]?.paths).toEqual(['/remote/shot.png'])
})

it('marks upload stalled after 30s without mayHaveArrived, keeps lease, and retries without re-uploading after success', async () => {
  vi.useFakeTimers()
  const key = 'upload-stall-retry'
  let attempts = 0
  let releaseCount = 0
  const signals: AbortSignal[] = []
  const posted: { text: string; paths: readonly string[] }[] = []
  const sender = delivery(key, {
    requestIds: false,
    prepareAttachments: () => ({
      prepare: ({ signal }) => {
        attempts += 1
        if (signal) {
          signals.push(signal)
        }
        if (attempts === 1) {
          return new Promise(() => {})
        }
        return Promise.resolve({ text: 'Ready @/remote/doc.txt', paths: ['/remote/shot.png'] })
      },
      release: () => {
        releaseCount += 1
      }
    }),
    post: async (entry) => {
      posted.push({ text: String(entry.event.data.text), paths: entry.paths })
      return { eventId: 'e20' }
    }
  })
  const pending = () => readPendingComments(key, [], sender)

  pending().send('Ready @/local/doc.txt', ['/local/shot.png'], 'e2')
  await vi.advanceTimersByTimeAsync(30_000)

  const stalled = firstPending(pending())
  expect(signals[0]?.aborted).toBe(true)
  expect(signals[0]?.reason).toBe('stalled')
  expect(stalled.mayHaveArrived).toBeUndefined()
  expect(releaseCount).toBe(0)
  expect(posted).toEqual([])
  expect(botItemPendingCommentNotice(stalled)).toEqual({
    kind: 'failure',
    canRetry: true,
    uploadFailed: true,
    uploadFailureReason: 'stalled'
  })

  pending().retry(stalled.event.id)
  expect(botItemPendingCommentNotice(firstPending(pending()))).toEqual({ kind: 'uploading' })
  await vi.runAllTimersAsync()

  expect(attempts).toBe(2)
  expect(releaseCount).toBe(1)
  expect(posted).toEqual([{ text: 'Ready @/remote/doc.txt', paths: ['/remote/shot.png'] }])
})

it('aborts an active upload, releases its lease, and unblocks queued comments on discard', async () => {
  const key = 'upload-discard'
  let capturedSignal: AbortSignal | undefined
  let released = false
  const posted: string[] = []
  const sender = delivery(key, {
    prepareAttachments: (entry) =>
      entry.paths.length > 0
        ? {
            prepare: ({ signal }) => {
              capturedSignal = signal
              return new Promise(() => {})
            },
            release: () => {
              released = true
            }
          }
        : null,
    post: async (entry) => {
      posted.push(String(entry.event.data.text))
      return { eventId: 'e30' }
    }
  })
  const pending = () => readPendingComments(key, [], sender)

  pending().send('Uploading', ['/local/a.png'], 'e2')
  pending().send('Queued after', [], 'e2')
  const first = firstPending(pending())
  await setImmediate()

  pending().discard(first.event.id)
  await setImmediate()
  await setImmediate()

  expect(capturedSignal?.aborted).toBe(true)
  expect(capturedSignal?.reason).toBe('dismiss')
  expect(released).toBe(true)
  expect(posted).toEqual(['Queued after'])
})

it('keeps a comment retryable and posts those behind it one at a time when its failure callback throws', async () => {
  const key = 'throwing-callback'
  const first = Promise.withResolvers<never>()
  const second = Promise.withResolvers<{ eventId: string }>()
  const posted: unknown[] = []
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const sender = delivery(key, {
    post: async ({ event: { data } }) => {
      posted.push(data.text)
      return data.text === 'A' ? first.promise : data.text === 'B' ? second.promise : {}
    },
    failed: () => {
      throw new Error('callback threw')
    }
  })
  const pending = () => readPendingComments(key, [], sender)
  try {
    pending().send('A', [], 'e2')
    pending().send('B', [], 'e2')
    await setImmediate()
    first.reject(new Error('refused'))
    await setImmediate()
    pending().send('C', [], 'e2')
    await setImmediate()
    expect(posted).toEqual(['A', 'B'])
    second.resolve({ eventId: 'e5' })
    await setImmediate()
    expect(posted).toEqual(['A', 'B', 'C'])
    expect(botItemPendingCommentNotice(firstPending(pending()))).toEqual({
      kind: 'failure',
      canRetry: true
    })
  } finally {
    logged.mockRestore()
  }
})

// A refused answer must not be reported as delivered, or the phone would leave the item and drop
// the draft. #91085.
it('reports an accepted answer and not a refused one', async () => {
  const key = 'accepted-answer'
  const delivered: string[] = []
  let refuse = true
  const sender = delivery(key, {
    post: async () => {
      if (refuse) {
        throw new Error('refused')
      }
      return { eventId: 'e9' }
    },
    delivered: (entry) => {
      if (acceptedItemAnswer(entry)) {
        delivered.push(entry.event.id)
      }
    }
  })
  const pending = () => readPendingComments(key, [], sender)
  pending().send('Yes', [], 'e2', 'ask-1')
  await setImmediate()
  const refused = firstPending(pending())
  expect(refused.failed).toBe(true)
  expect(acceptedItemAnswer(refused)).toBe(false)
  expect(delivered).toEqual([])

  refuse = false
  pending().retry(refused.event.id)
  await setImmediate()
  expect(delivered).toEqual([refused.event.id])
  expect(acceptedItemAnswer({ ...refused, failed: false, questionId: 'ask-1' })).toBe(true)
  expect(acceptedItemAnswer({ ...refused, failed: false, plain: true, questionId: 'ask-1' })).toBe(
    false
  )
})

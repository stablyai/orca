import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemEvent } from './bot-items'
import {
  BotItemCommentMayHaveArrived,
  createBotItemPendingCommentsHook,
  type BotItemPendingCommentDelivery,
  type BotItemPendingComments,
  type BotItemPendingIntent
} from './bot-item-pending-comments'
import {
  botItemPendingCommentNotice,
  botItemPendingCommentRow
} from './bot-item-pending-comment-row'
import { botItemRefusedReplyText } from './bot-item-refused-reply'
import { addBotItemViewReread, rereadBotItemViews } from './bot-item-view-rereads'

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

it('restores a refused reply and rereads the reopened item on the original host', async () => {
  const key = 'host-a\0bot\0item'
  const otherKey = 'host-b\0bot\0item'
  const post = Promise.withResolvers<never>()
  let hostAsk = 'e2'
  let closedAsk = 'e2'
  let reopenedAsk = 'e2'
  let otherAsk = 'e2'
  let draft = ''
  const sender = delivery(key, {
    post: () => post.promise,
    returnText: (text) => {
      draft = text
    }
  })
  const pending = () => readPendingComments(key, [], sender)
  const closeFirstView = addBotItemViewReread(key, () => {
    closedAsk = hostAsk
  })
  pending().send('Yes', [], 'e2', 'e2')
  closeFirstView()
  const closeReopenedView = addBotItemViewReread(key, () => {
    reopenedAsk = hostAsk
  })
  const closeOtherView = addBotItemViewReread(otherKey, () => {
    otherAsk = hostAsk
  })

  try {
    hostAsk = 'e3'
    post.reject(Object.assign(new Error('new question'), { code: 'item_changed' }))
    await setImmediate()
    expect({ draft, closedAsk, reopenedAsk, otherAsk }).toEqual({
      draft: 'Yes',
      closedAsk: 'e2',
      reopenedAsk: 'e3',
      otherAsk: 'e2'
    })
    expect(pending().shown).toEqual([])
  } finally {
    closeReopenedView()
    closeOtherView()
  }
})

it('shows a phone reply on its own card and keeps it recoverable', async () => {
  const key = 'inline'
  const post = Promise.withResolvers<never>()
  const sender = delivery(key, { post: () => post.promise })
  const pending = () => readPendingComments(key, [], sender)
  const intent: BotItemPendingIntent = {
    askId: 'e2',
    shape: { body: '', decisions: [{ question: 'Ship?', replies: [] }] },
    answers: ['Yes']
  }
  pending().send('Yes', [], 'e2', 'e2', false, [], [], intent)
  const first = firstPending(pending())
  const sent = { askId: 'e2', text: 'Yes', answers: ['Yes'], intent }
  expect(botItemPendingCommentRow(first, { sent }).entry.event.data.text).toBe('Yes')
  expect(botItemPendingCommentRow(first, { sent: null }).entry.event.data.text).toBe('Yes')

  post.reject(new Error('paused'))
  await setImmediate()
  expect(botItemPendingCommentRow(firstPending(pending()), { sent }).notice).toEqual({
    kind: 'failure',
    canRetry: true
  })
  pending().discard(first.event.id)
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

it('passes unrewritten text to returnText on item_changed so held answers strip cleanly without leaking remote paths', async () => {
  const key = 'upload-item-changed-refused'
  const shape = {
    body: '',
    decisions: [
      { question: 'Spec?', replies: [] },
      { question: 'Ship?', replies: [] }
    ]
  }
  const intent: BotItemPendingIntent = {
    askId: 'e2',
    shape,
    answers: ['See @/local/spec.md', 'Yes']
  }
  const originalText = 'Spec? → See @/local/spec.md\nShip? → Yes'
  const preparedText = 'Spec? → See @/remote/spec.md\nShip? → Yes'
  const postedTexts: string[] = []
  let returnedText: string | null = null
  let returnedEntryIntent: BotItemPendingIntent | undefined
  const sender = delivery(key, {
    prepareAttachments: () => ({
      prepare: async () => ({ text: preparedText, paths: [] }),
      release: () => {}
    }),
    post: async (entry) => {
      postedTexts.push(String(entry.event.data.text))
      throw Object.assign(new Error('new question'), { code: 'item_changed' })
    },
    returnText: (text, entry) => {
      returnedText = text
      returnedEntryIntent = entry.intent
    }
  })
  const pending = () => readPendingComments(key, [], sender)

  pending().send(originalText, [], 'e2', 'e2', false, [], [], intent)
  await setImmediate()
  await setImmediate()

  expect(postedTexts).toEqual([preparedText])
  expect(returnedText).toBe(originalText)
  expect(botItemRefusedReplyText(returnedEntryIntent, returnedText ?? '', originalText)).toBe('')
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

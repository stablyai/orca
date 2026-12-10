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

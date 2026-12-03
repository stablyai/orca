import { expect, it } from 'vitest'
import { BotItemsOwnerMark } from '../rpc-contract/bots-items-params'
import {
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  mergeBotItemActivityMarks,
  prunedBotItemActivityMark
} from './bot-item-activity-marks'

it('keeps a read forward-only unless the bot cursor covers it and the write drops it', () => {
  const stored = { a: { seen: 200 }, b: { seen: 50 } }
  const next = mergeBotItemActivityMarks(
    stored,
    // a: a stale device's clear without the read; b: a device pruning a read the cursor covers.
    { a: { cleared: 300 }, b: { cleared: 60 } },
    100
  )
  expect(next).toEqual({ a: { cleared: 300, seen: 200 }, b: { cleared: 60 } })
  expect(mergeBotItemActivityMarks(next, { a: { seen: 150 } }, 100).a).toEqual({ seen: 200 })
  expect(mergeBotItemActivityMarks(next, { a: null }, 100).a).toBeUndefined()
})

it('prunes a mark only by what the item is now', () => {
  const listed = { othersLast: 5, listed: true }
  const mark = { seen: 5, unread: 5 }
  // Still deciding the row: the same mark, even if it was cleared and restored to this value meanwhile.
  expect(prunedBotItemActivityMark(mark, listed, 0)).toBe(mark)
  expect(prunedBotItemActivityMark(mark, null, 0)).toBeNull()
  expect(prunedBotItemActivityMark(mark, { othersLast: 7, listed: true }, 0)).toEqual({ seen: 5 })
  expect(prunedBotItemActivityMark(mark, { othersLast: 5, listed: false }, 0)).toEqual({ seen: 5 })
  expect(prunedBotItemActivityMark({ seen: 5 }, listed, 5)).toBeNull()
  expect(prunedBotItemActivityMark({ seen: 5 }, listed, 4)).toEqual({ seen: 5 })
  expect(prunedBotItemActivityMark({ seen: 5, cleared: 5 }, listed, 9)).toEqual({
    seen: 5,
    cleared: 5
  })
})

it('decodes a mark call with or without prune asks, and bounds the asks', () => {
  // A client from before prune asks sends only marks; a host from before them drops the field it doesn't know.
  expect(BotItemsOwnerMark.parse({ botId: 'b', marks: { x: null } })).toEqual({
    botId: 'b',
    marks: { x: null }
  })
  expect(BotItemsOwnerMark.parse({ botId: 'b', marks: {}, prune: ['x'] }).prune).toEqual(['x'])
  const many = Array.from(
    { length: BOT_ITEM_ACTIVITY_MARKS_PER_CALL + 1 },
    (_, index) => `i${index}`
  )
  expect(BotItemsOwnerMark.safeParse({ botId: 'b', marks: {}, prune: many }).success).toBe(false)
})

import { expect, it } from 'vitest'
import {
  applyBotItemActivityMarkPrunes,
  mergeBotItemActivityMarks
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

it('applies a prune only while the mark is unchanged and, when gone, the item has left Needs you', () => {
  const marks = { a: { unread: 5 }, b: { cleared: 3 }, c: { seen: 4, unread: 4 }, d: { seen: 2 } }
  const next = applyBotItemActivityMarkPrunes(
    marks,
    {
      // Still in Needs you on the host: kept.
      a: { from: { unread: 5 }, to: null, gone: true },
      // Left Needs you: deleted.
      b: { from: { cleared: 3 }, to: null, gone: true },
      // A live item's cleanup: applied as given.
      c: { from: { seen: 4, unread: 4 }, to: { seen: 4 } },
      // Changed since the device saw it: kept.
      d: { from: { seen: 1 }, to: null },
      // No mark here any more: nothing to do.
      e: { from: { seen: 1 }, to: null, gone: true }
    },
    new Set(['a'])
  )
  expect(next).toEqual({ a: { unread: 5 }, c: { seen: 4 }, d: { seen: 2 } })
  expect(applyBotItemActivityMarkPrunes(marks, {}, new Set())).toBe(marks)
})

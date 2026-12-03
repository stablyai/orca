import { expect, it } from 'vitest'
import { mergeBotItemActivityMarks } from './bot-item-activity-marks'

it('keeps a read forward-only unless the bot cursor covers it and the write drops it', () => {
  const stored = { a: { seen: 200 }, b: { seen: 50 } }
  const next = mergeBotItemActivityMarks(
    stored,
    // a: a stale device's clear without the read; b: a device pruning a read the cursor covers.
    { a: { cleared: 300 }, b: { cleared: 60 } },
    100
  )
  expect(next).toEqual({ a: { cleared: 300, seen: 200 }, b: { cleared: 60 } })
  // A stale read neither lowers the read nor drops the clear it never saw.
  expect(mergeBotItemActivityMarks(next, { a: { seen: 150 } }, 100).a).toEqual({
    seen: 200,
    cleared: 300
  })
  expect(mergeBotItemActivityMarks(next, { a: null }, 100).a).toBeUndefined()
})

it("keeps another device's clear and newer unread when a stale device reads", () => {
  // Another device cleared `a` and re-marked `b` unread at e8; this one, still listing e7, reads both.
  const stored = { a: { seen: 5, cleared: 7 }, b: { seen: 8, unread: 8 }, c: { unread: 8 } }
  const next = mergeBotItemActivityMarks(stored, { a: { seen: 7 }, b: { seen: 7 }, c: { seen: 7 } })
  expect(next).toEqual({
    a: { seen: 7, cleared: 7 },
    b: { seen: 8, unread: 8 },
    c: { seen: 7, unread: 8 }
  })
  // A stale clear keeps the newer unread too: the clearing device never saw e8.
  expect(mergeBotItemActivityMarks(stored, { c: { cleared: 7 } }).c).toEqual({
    cleared: 7,
    unread: 8
  })
  // An older unread from a stale device doesn't replace a newer one.
  expect(mergeBotItemActivityMarks(stored, { c: { seen: 7, unread: 7 } }).c).toEqual({
    seen: 7,
    unread: 8
  })
})

it('drops an unread a write reads or clears through, and an unread on a row cleared through it', () => {
  const stored = { a: { seen: 7, unread: 7 }, b: { seen: 7, unread: 7 }, c: { cleared: 7 } }
  const next = mergeBotItemActivityMarks(stored, {
    a: { seen: 7 },
    b: { seen: 7, cleared: 7 },
    // Re-marked unread on a device that hadn't yet seen the other's clear: the hidden row stays hidden.
    c: { seen: 7, unread: 7 }
  })
  expect(next).toEqual({ a: { seen: 7 }, b: { seen: 7, cleared: 7 }, c: { seen: 7, cleared: 7 } })
  // An unread on a newer event than the clear brings the row back, unread.
  expect(mergeBotItemActivityMarks(stored, { c: { seen: 9, unread: 9 } }).c).toEqual({
    seen: 9,
    cleared: 7,
    unread: 9
  })
})

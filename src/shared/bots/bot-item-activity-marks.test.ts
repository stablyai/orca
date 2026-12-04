import { expect, it } from 'vitest'
import { BotItemsOwnerMark } from '../rpc-contract/bots-items-params'
import {
  BOT_ITEM_ACTIVITY_MARKS_PER_BOT,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  mergeBotItemActivityMarks,
  mergeBotItemActivityMarksUnbounded,
  normalizeBotItemActivityMarksByUid,
  ownBotItemMark,
  prunedBotItemActivityMark,
  retainBotItemActivityMarks
} from './bot-item-activity-marks'
import { BotSchema } from './bot-record-schemas'

it('keeps a read forward-only unless the bot cursor covers it and the write drops it', () => {
  const stored = { a: { seen: 200 }, b: { seen: 50 } }
  const next = mergeBotItemActivityMarks(
    stored,
    // a: a stale device's clear without the read; b: a device pruning a read the cursor covers.
    { a: { cleared: 300 }, b: { cleared: 60 } },
    100
  )
  expect(next).toEqual({ a: { cleared: 300, seen: 200 }, b: { cleared: 60 } })
  expect(mergeBotItemActivityMarks(next, { a: { seen: 150 } }, 100).a).toEqual({
    seen: 200,
    cleared: 300
  })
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

it("past the per-bot cap drops reads only first, oldest first, and an owner's clears and unreads last", () => {
  const stored: Record<string, { seen?: number; cleared?: number; unread?: number }> = {}
  // Oldest first: a clear and an unread, then reads only.
  stored.cleared = { cleared: 1 }
  stored.unread = { seen: 1, unread: 1 }
  for (let index = 0; index < BOT_ITEM_ACTIVITY_MARKS_PER_BOT - 2; index++) {
    stored[`read-${index}`] = { seen: 1 }
  }
  const next = mergeBotItemActivityMarks(stored, { added: { cleared: 2 }, read: { seen: 2 } })
  expect(Object.keys(next)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
  expect(next).toMatchObject({ cleared: { cleared: 1 }, unread: { seen: 1, unread: 1 } })
  expect(next['read-0']).toBeUndefined()
  expect(next['read-1']).toBeUndefined()
  expect(next['read-2']).toEqual({ seen: 1 })
  expect(next).toMatchObject({ added: { cleared: 2 }, read: { seen: 2 } })
  // With no read only left, the oldest clear or unread goes.
  const choices = Object.fromEntries(
    Array.from({ length: BOT_ITEM_ACTIVITY_MARKS_PER_BOT }, (_, index) => [
      `choice-${index}`,
      { cleared: 1 }
    ])
  )
  const full = mergeBotItemActivityMarks(choices, { newest: { unread: 3 } })
  expect(full['choice-0']).toBeUndefined()
  expect(full.newest).toEqual({ unread: 3 })
  expect(Object.keys(full)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
})

it("past the per-bot cap keeps this call's new read over a saved clear or unread", () => {
  const choices = Object.fromEntries(
    Array.from({ length: BOT_ITEM_ACTIVITY_MARKS_PER_BOT }, (_, index) => [
      `choice-${index}`,
      index % 2 === 0 ? { cleared: 1 } : { seen: 1, unread: 1 }
    ])
  )
  const next = mergeBotItemActivityMarks(choices, { read: { seen: 5 } })
  expect(Object.keys(next)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
  expect(next.read).toEqual({ seen: 5 })
  expect(next['choice-0']).toBeUndefined()
  expect(next['choice-1']).toEqual({ seen: 1, unread: 1 })
})

it('past the per-bot cap drops an older saved read before a saved clear or unread, keeping the new read', () => {
  const stored: Record<string, { seen?: number; cleared?: number; unread?: number }> = {
    old: { seen: 1 }
  }
  for (let index = 0; index < BOT_ITEM_ACTIVITY_MARKS_PER_BOT - 1; index++) {
    stored[`choice-${index}`] = index % 2 === 0 ? { cleared: 1 } : { seen: 1, unread: 1 }
  }
  const next = mergeBotItemActivityMarks(stored, { read: { seen: 5 } })
  expect(Object.keys(next)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
  expect(next.old).toBeUndefined()
  expect(next.read).toEqual({ seen: 5 })
  for (let index = 0; index < BOT_ITEM_ACTIVITY_MARKS_PER_BOT - 1; index++) {
    expect(next[`choice-${index}`]).toBeDefined()
  }
})

it("keeps another device's concurrent clear and newer unread under a stale device's whole-mark write", () => {
  // a: device A cleared at 300; b: device A re-marked event 400 unread. Device B then reads from its older snapshot.
  const stored = { a: { seen: 200, cleared: 300 }, b: { seen: 300, unread: 400 } }
  const next = mergeBotItemActivityMarks(stored, { a: { seen: 250 }, b: { seen: 350 } })
  expect(next).toEqual({ a: { seen: 250, cleared: 300 }, b: { seen: 350, unread: 400 } })
  // A write that saw the unread's event (a read through it) or cleared past it still drops it.
  expect(mergeBotItemActivityMarks(next, { b: { seen: 400 } }).b).toEqual({ seen: 400 })
  expect(mergeBotItemActivityMarks(next, { b: { cleared: 400 } }).b).toEqual({
    seen: 350,
    cleared: 400
  })
  // An unread made without seeing a later clear stays hidden behind it.
  expect(mergeBotItemActivityMarks(next, { a: { unread: 280 } }).a).toEqual({
    seen: 250,
    cleared: 300
  })
})

it('salvages a host record mark by mark, and reads an absent or malformed record as unsupported (P1)', () => {
  const record = {
    'u-1': { seen: 5 },
    'u-2': { cleared: 7, extra: 1 },
    'u-3': { seen: -1 }
  }
  expect(normalizeBotItemActivityMarksByUid(record)).toEqual({
    'u-1': { seen: 5 },
    'u-2': { cleared: 7 }
  })
  for (const value of [undefined, null, 'marks', 3, [{ seen: 5 }]]) {
    expect(normalizeBotItemActivityMarksByUid(value)).toBeUndefined()
  }
  const bot = BotSchema.parse({
    id: 'b1',
    name: 'Bot',
    hostId: 'local',
    folder: 'bot',
    folderWorkspaceId: 'fw',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true
    },
    members: [],
    slack: null,
    createdAt: 1,
    updatedAt: 1,
    itemActivityMarks: record
  })
  expect(bot.itemActivityMarks).toEqual({
    'u-1': { seen: 5 },
    'u-2': { cleared: 7 }
  })
})

it('treats any uid as a plain key, never reaching a prototype (P1)', () => {
  // JSON.parse keeps `__proto__` as an own key, as a record or a call from another device may carry it.
  const record = normalizeBotItemActivityMarksByUid(
    JSON.parse('{"__proto__": {"seen": 3}, "constructor": {"seen": 4}}')
  )
  expect(Object.keys(record ?? {})).toEqual(['__proto__', 'constructor'])
  expect(ownBotItemMark(record, '__proto__')).toEqual({ seen: 3 })
  // A uid with no mark of its own reads as none, never as what a plain object inherits.
  expect(ownBotItemMark({}, 'constructor')).toBeUndefined()
  expect(ownBotItemMark({}, 'toString')).toBeUndefined()

  const changes = JSON.parse('{"__proto__": {"unread": 9}, "toString": {"cleared": 2}}')
  for (const merged of [
    mergeBotItemActivityMarksUnbounded(record, changes, 0),
    mergeBotItemActivityMarks(record, changes)
  ]) {
    expect(Object.keys(merged).sort()).toEqual(['__proto__', 'constructor', 'toString'])
    expect(merged['__proto__']).toEqual({ seen: 3, unread: 9 })
    expect(merged.toString).toEqual({ cleared: 2 })
  }
  const live = new Map([
    ['__proto__', 9],
    ['constructor', 4]
  ])
  expect(Object.keys(retainBotItemActivityMarks(record ?? {}, live, new Set()))).toEqual([
    'constructor'
  ])
  expect(Object.prototype).not.toHaveProperty('seen')
  expect(Object.prototype).not.toHaveProperty('unread')
})

it('reads a saved bot with `__proto__` keys without touching a prototype, keeping every item mark (P1)', () => {
  // Written as JSON text: an object literal would set a prototype instead of keeping the key.
  const saved = `{"id":"b1","name":"Bot","hostId":"local","folder":"bot","folderWorkspaceId":"fw",
    "agent":"codex","avatar":null,"paused":false,"members":[],"slack":null,"createdAt":1,"updatedAt":1,
    "notifications":{"needsPermission":true,"taskComplete":true,"couldNotFinish":true},
    "itemActivityMarks":{"__proto__":{"seen":3},"u-1":{"seen":5},"constructor":{"cleared":2}},
    "itemIntentFence":[["__proto__",2],["1",1],["win",4]]}`
  const bot = BotSchema.parse(JSON.parse(saved))
  const marks = bot.itemActivityMarks ?? {}
  // Item uids are UUIDs: a `__proto__` key names no item, and is dropped rather than read as a prototype.
  expect(ownBotItemMark(marks, '__proto__')).toBeUndefined()
  expect(ownBotItemMark(marks, 'u-1')).toEqual({ seen: 5 })
  expect(ownBotItemMark(marks, 'constructor')).toEqual({ cleared: 2 })
  expect(Object.keys(marks).sort()).toEqual(['constructor', 'u-1'])
  expect(marks).not.toHaveProperty('seen')
  // A client id is any string: the fence keeps every entry, in order.
  expect(bot.itemIntentFence).toEqual([
    ['__proto__', 2],
    ['1', 1],
    ['win', 4]
  ])
  expect(BotSchema.parse(JSON.parse(JSON.stringify(bot)))).toEqual(bot)
  expect(Object.prototype).not.toHaveProperty('seen')
  expect(Object.prototype).not.toHaveProperty('cleared')
})

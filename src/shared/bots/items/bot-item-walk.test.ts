import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from './bot-item.test-fixture'
import { groupBotItems } from '../bot-item-groups'
import { botItemWalkDrop, botItemWalkExtend, botItemWalkOf, botItemWalkStep } from './bot-item-walk'

const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY
const groups = groupBotItems(
  [
    makeTestBotItem(4, { lastActivityAt: NOW }),
    makeTestBotItem(5, { lastActivityAt: NOW - DAY }),
    makeTestBotItem(6, { lastActivityAt: NOW - 2 * DAY }),
    makeTestBotItem(9, { snoozedUntil: NOW + DAY }),
    makeTestBotItem(10, { status: 'planned', snoozedUntil: NOW + 2 * DAY }),
    makeTestBotItem(11, { lastActivityAt: NOW - 9 * DAY }),
    makeTestBotItem(12, { status: 'waiting', lastActivityAt: NOW - 9 * DAY }),
    makeTestBotItem(13, { status: 'done', lastActivityAt: NOW }),
    makeTestBotItem(14, { status: 'canceled', lastActivityAt: NOW - DAY }),
    makeTestBotItem(15, { status: 'done', lastActivityAt: NOW - 2 * DAY })
  ],
  5,
  NOW,
  'e10'
)

describe('board walks', () => {
  const counts = { done: 3, canceled: 1 }
  it('keeps closed columns separate through mixed pages and a deletion', () => {
    const done = botItemWalkOf(groups, 4, 'uid-13', counts)!
    const canceled = botItemWalkOf(groups, 4, 'uid-14', counts)!
    expect(done.uids).toEqual(['uid-13', 'uid-15'])
    expect(done.total).toBe(3)
    expect(botItemWalkStep(done, 'uid-15', 1)).toEqual({ kind: 'page' })
    expect(canceled.uids).toEqual(['uid-14'])
    expect(canceled.total).toBe(1)
    expect(botItemWalkStep(canceled, 'uid-14', 1)).toBeNull()
    const skipped = botItemWalkExtend(done, [makeTestBotItem(16, { status: 'canceled' })], false)
    expect(skipped).toBe(done)
    const read = botItemWalkExtend(
      botItemWalkDrop(skipped, 'uid-13'),
      [makeTestBotItem(17, { status: 'canceled' }), makeTestBotItem(18, { status: 'done' })],
      true
    )
    expect(read.uids).toEqual(['uid-15', 'uid-18'])
    expect(read.total).toBe(2)
  })

  it('walks from fresh to stale in column order and leaves snoozes separate', () => {
    const fresh = botItemWalkOf(groups, 4, 'uid-4', counts)!
    const stale = botItemWalkOf(groups, 4, 'uid-11', counts)!
    expect(fresh.uids).toEqual(['uid-4', 'uid-5', 'uid-6', 'uid-11'])
    expect(stale).toEqual(fresh)
    expect(botItemWalkStep(fresh, 'uid-6', 1)).toEqual({ kind: 'open', uid: 'uid-11' })
    expect(botItemWalkOf(groups, 4, 'uid-9', counts)?.uids).toEqual(['uid-9', 'uid-10'])
  })

  it('keeps the combined Closed and Stale sections without a board projection', () => {
    expect(botItemWalkOf(groups, 4, 'uid-13')).toEqual({
      uids: ['uid-13', 'uid-14', 'uid-15'],
      total: 4
    })
    expect(botItemWalkOf(groups, 4, 'uid-11')).toEqual({ uids: ['uid-12', 'uid-11'], total: 2 })
  })
})

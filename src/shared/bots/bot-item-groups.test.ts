import { expect, it } from 'vitest'
import { makeTestBotItem } from './items/bot-item.test-fixture'
import { botItemsNeedingOwner, groupBotItems } from './bot-item-groups'

it('keeps old Needs you items visible, including after a snooze, while other work can go stale', () => {
  const day = 86_400_000
  const now = 20 * day
  const asking = makeTestBotItem(1, { status: 'needs_you', lastActivityAt: now - 6 * day })
  const snoozed = { ...asking, uid: 'uid-2', number: 2, snoozedUntil: now + day }
  const working = makeTestBotItem(3, { status: 'working', lastActivityAt: now - 5 * day })
  const waiting = makeTestBotItem(4, { status: 'waiting', lastActivityAt: now - 5 * day })
  const planned = makeTestBotItem(5, { status: 'planned', lastActivityAt: now - 15 * day })
  const rows = [asking, snoozed, working, waiting, planned]

  const groups = groupBotItems(rows, 5, now, 'e10')
  expect(groups.needs_you).toEqual([asking])
  expect(groups.snoozed).toEqual([snoozed])
  expect(groups.stale).toEqual([waiting, working, planned])
  expect(botItemsNeedingOwner(rows, 5, now)).toBe(1)
  expect(botItemsNeedingOwner(rows, 5, now + day)).toBe(2)
})

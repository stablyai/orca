import { expect, it } from 'vitest'
import { makeTestBotItem } from './bot-item.test-fixture'
import { BOT_ITEM_GROUP_IDS, groupBotItems } from './bot-item-groups'
import { BotItemSchema } from './bot-item-schema'

it('lists one Needs you section in priority and ask order before the existing sections', () => {
  const items = [
    makeTestBotItem(1, { priority: 'urgent', lastActivityAt: 60 }),
    makeTestBotItem(2, { status: 'needs_you', priority: 'low' }),
    makeTestBotItem(3, {
      status: 'needs_you',
      priority: 'high',
      question: { eventId: 'e60', text: 'Middle question' },
      lastEventId: 'e60',
      lastActivityAt: 60
    }),
    makeTestBotItem(4, { status: 'waiting' }),
    makeTestBotItem(5, { status: 'needs_you', priority: 'urgent' }),
    makeTestBotItem(6, { status: 'needs_you' }),
    makeTestBotItem(7, {
      status: 'needs_you',
      priority: 'high',
      question: { eventId: 'e40', text: 'Older question' },
      lastEventId: 'e90',
      lastActivityAt: 90
    }),
    makeTestBotItem(8, { priority: 'urgent', lastActivityAt: 80 }),
    makeTestBotItem(9, { status: 'done', priority: 'urgent' }),
    makeTestBotItem(10, { status: 'done', priority: 'low', lastActivityAt: 100 }),
    makeTestBotItem(11, {
      status: 'needs_you',
      priority: 'high',
      question: { eventId: 'e70', text: 'Newest question' },
      lastEventId: 'e100',
      lastActivityAt: 100
    })
  ]

  const groups = groupBotItems(
    items.map((item) => BotItemSchema.parse(item)),
    null,
    100,
    'e10'
  )
  const sections = BOT_ITEM_GROUP_IDS.filter((id) => groups[id].length > 0)

  expect(sections.map((id) => [id, groups[id].map(({ number }) => number)])).toEqual([
    ['needs_you', [5, 7, 3, 11, 6, 2]],
    ['working', [8, 1]],
    ['waiting', [4]],
    ['closed', [10, 9]]
  ])
})

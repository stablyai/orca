import { expect, it } from 'vitest'
import { groupBotsItems } from '../bot-item-groups'
import { makeTestBotItem } from './bot-item.test-fixture'
import { BOT_ITEM_BOARD_COLUMN_IDS, botItemBoardColumn } from './bot-item-board'

const DAY = 86_400_000
const now = 100 * DAY

// Catches items silently missing from the board: a snoozed, stale or canceled item has no column of its own.
it('puts every item of every bot on the board once, under its own status', () => {
  const at = { createdAt: now, updatedAt: now, lastActivityAt: now }
  const old = {
    createdAt: now - 60 * DAY,
    updatedAt: now - 60 * DAY,
    lastActivityAt: now - 60 * DAY
  }
  const groups = groupBotsItems(
    [
      {
        staleDays: 7,
        seenEventId: '',
        items: [
          makeTestBotItem(1, { ...at, status: 'needs_you' }),
          makeTestBotItem(2, { ...at, status: 'needs_you', snoozedUntil: now + DAY }),
          makeTestBotItem(3, { ...old, status: 'planned' }),
          makeTestBotItem(4, { ...at, status: 'canceled', closedAt: now })
        ]
      },
      {
        staleDays: null,
        seenEventId: '',
        items: [
          makeTestBotItem(5, { ...at, status: 'working' }),
          makeTestBotItem(6, { ...at, status: 'waiting' }),
          makeTestBotItem(7, { ...old, status: 'planned' }),
          makeTestBotItem(8, { ...at, status: 'done', closedAt: now })
        ]
      }
    ],
    now
  )
  const board = Object.fromEntries(
    BOT_ITEM_BOARD_COLUMN_IDS.map((id) => {
      const { items, folds } = botItemBoardColumn(groups, id)
      return [
        id,
        {
          items: items.map((item) => item.number),
          ...Object.fromEntries(folds.map((fold) => [fold.id, fold.items.map((i) => i.number)]))
        }
      ]
    })
  )
  expect(board).toEqual({
    needs_you: { items: [1], snoozed: [2] },
    working: { items: [5] },
    waiting: { items: [6] },
    planned: { items: [7], stale: [3] },
    done: { items: [8], canceled: [4] }
  })
})

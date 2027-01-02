import { expect, it } from 'vitest'
import { makeTestBotItem } from './bot-item.test-fixture'
import { groupBotItems } from '../bot-item-groups'
import { boardColumnPage, projectBotItemsBoardColumns } from './bot-item-board-columns'

const day = 86_400_000
const now = 20 * day

it('preserves each filtered item once across shuffled updates, including stale waits and snoozes', () => {
  const rows = [
    makeTestBotItem(1, { status: 'needs_you' }),
    makeTestBotItem(2, { status: 'waiting' }),
    makeTestBotItem(3, { status: 'waiting', snoozedUntil: now + day }),
    makeTestBotItem(4, { status: 'planned' }),
    makeTestBotItem(5, { status: 'done' }),
    makeTestBotItem(6, { status: 'canceled' }),
    makeTestBotItem(7, { lastActivityAt: now }),
    makeTestBotItem(8)
  ]
  let seed = 42
  for (let round = 0; round < 100; round++) {
    for (let i = rows.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const j = seed % (i + 1)
      ;[rows[i], rows[j]] = [rows[j], rows[i]]
    }
    const waiting = round % 2 === 0
    const filtered = rows.filter((item) => waiting || item.number !== 2)
    const board = projectBotItemsBoardColumns(groupBotItems(filtered, 5, now, 'e10'), {
      done: 6,
      canceled: 12
    })
    expect(board.columns.map((c) => c.id)).toEqual(
      waiting
        ? ['needs_you', 'working', 'waiting', 'planned', 'done', 'canceled']
        : ['needs_you', 'working', 'planned', 'done', 'canceled']
    )
    expect(board.columns[1].items.map((item) => item.number)).toEqual([7, 8])
    expect(board.snoozedItems.map((item) => item.number)).toEqual([3])
    const loaded = board.columns.flatMap((c) => c.items).concat(board.snoozedItems)
    expect(loaded.map((item) => item.uid).sort()).toEqual(filtered.map((item) => item.uid).sort())
    expect(board.activeTotal).toBe(waiting ? 11 : 10)
    expect(board.columns.reduce((sum, column) => sum + column.percent, 0)).toBe(100)
    expect(board.columns.at(-1)?.percent).toBe(0)
  }
})

it('has zero progress when only canceled work remains', () => {
  const groups = groupBotItems([makeTestBotItem(1, { status: 'canceled' })], null, now, '')
  const board = projectBotItemsBoardColumns(groups, {})
  expect(board.activeTotal).toBe(0)
  expect(board.columns.map((column) => column.percent)).toEqual([0, 0, 0, 0, 0])
})

it('reveals loaded cards before paging and never borrows counts from the other closed column', () => {
  const items = [1, 2, 3, 4, 5].map((n) =>
    makeTestBotItem(n, { status: n === 5 ? 'canceled' : 'done' })
  )
  const { columns } = projectBotItemsBoardColumns(groupBotItems(items, null, now, ''), {
    done: 7,
    canceled: 0
  })
  const [done, canceled] = columns.slice(-2)
  expect(boardColumnPage(done, false)).toMatchObject({ hiddenCount: 4, read: false })
  expect(boardColumnPage(done, false).shown.map((item) => item.number)).toEqual([4, 3, 2])
  expect(boardColumnPage(done, true)).toMatchObject({ hiddenCount: 3, read: true })
  expect(boardColumnPage(canceled, false)).toMatchObject({ hiddenCount: 0, read: false })
  const empty = projectBotItemsBoardColumns(groupBotItems([], null, now, ''), { canceled: 9 })
  expect(boardColumnPage(empty.columns[4], false)).toEqual({
    shown: [],
    hiddenCount: 9,
    read: true
  })
})

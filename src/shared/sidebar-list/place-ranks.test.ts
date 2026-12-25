import { expect, it } from 'vitest'
import { sortBotsBySidebarOrder } from '../bots/workspaces/bot-homes'
import { placeRanks } from './place-ranks'

type Bot = { id: string; sidebarOrder?: number; createdAt: number }
const saved = (bots: readonly Bot[]): string =>
  sortBotsBySidebarOrder(bots)
    .map(({ id }) => id)
    .join('')
const save = (bots: readonly Bot[], shown: string, known: readonly Bot[] = bots): Bot[] => {
  const rows = sortBotsBySidebarOrder(known).map(({ id, sidebarOrder }) => ({
    id,
    rank: sidebarOrder
  }))
  const ranks = new Map(placeRanks(rows, [...shown]).map(({ id, rank }) => [id, rank]))
  return bots.map((bot) => ({ ...bot, sidebarOrder: ranks.get(bot.id) ?? bot.sidebarOrder }))
}
const bots = (ids: string, rankOf: (index: number) => number | undefined): Bot[] =>
  [...ids].map((id, index) => ({ id, sidebarOrder: rankOf(index), createdAt: 100 - index }))

it('hands the shown rows their own ranks, so rows that are not loaded keep their places', () => {
  const all = bots('ABCDEF', (index) => index)
  const known = all.filter(({ id }) => !'BC'.includes(id))

  expect(saved(save(all, 'FA', known))).toBe('FBCDEA')
})

it('keeps both changes when two windows reorder different rows, one after the other', () => {
  const first = save(
    bots('ABCD', () => undefined),
    'CA'
  )

  expect(saved(save(first, 'DB'))).toBe('CDAB')
})

it('numbers only from the first row that moved', () => {
  const rows = [...'ABCD'].map((id) => ({ id }))

  expect(placeRanks(rows, ['A', 'C', 'B', 'D'])).toEqual([
    { id: 'C', rank: 0 },
    { id: 'B', rank: 1 },
    { id: 'D', rank: 2 }
  ])
  expect(
    placeRanks(
      [...'ABCD'].map((id) => ({ id, rank: 2 })),
      ['A', 'B', 'C', 'D']
    )
  ).toEqual([])
})

it('gives random partial orders without moving any other row', () => {
  let state = 78092
  const below = (limit: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
  for (let run = 0; run < 300; run++) {
    const all = bots('ABCDEFGHIJ', () => (below(4) ? below(12) : undefined))
    const before = saved(all)
    const shown = [...before].filter(() => below(2))
    const wanted = shown
      .map((id) => ({ id, at: below(1e6) }))
      .sort((a, b) => a.at - b.at)
      .map(({ id }) => id)
      .join('')
    const after = saved(save(all, wanted))
    let next = 0
    expect(after).toBe([...before].map((id) => (shown.includes(id) ? wanted[next++] : id)).join(''))
  }
})

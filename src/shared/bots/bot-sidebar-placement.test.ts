import { describe, expect, it } from 'vitest'
import {
  nestBotSidebarEntries,
  normalizeBotSidebarPlacements,
  withBotSidebarPlacement
} from './bot-sidebar-placement'

const bot = (id: string) => ({ id, kind: 'bot' as const })
const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id)

describe('nestBotSidebarEntries', () => {
  it('lists every bot once, never losing one to a cycle or a missing main bot', () => {
    const arranged = ['a', 'b', 'c', 'd', 'e', 'f'].map(bot)
    const placements = normalizeBotSidebarPlacements({
      a: { parent: 'b' },
      b: { parent: 'a' },
      c: { parent: 'gone' },
      d: { parent: 'f', helpersOpen: true },
      e: { parent: 'd' },
      f: { helpersOpen: true }
    })
    const { entries, parentOf } = nestBotSidebarEntries(arranged, placements, {
      showHidden: false,
      keep: () => false
    })
    expect(ids(entries)).toEqual(['a', 'b', 'c', 'e', 'f', 'd'])
    expect([...parentOf]).toEqual([['d', 'f']])
  })

  it('folds helpers by default and leaves hidden bots out unless shown or open', () => {
    const arranged = ['main', 'helper', 'hidden'].map(bot)
    const placements = { helper: { parent: 'main' }, hidden: { hidden: true as const } }
    const folded = nestBotSidebarEntries(arranged, placements, {
      showHidden: false,
      keep: () => false
    })
    expect(ids(folded.entries)).toEqual(['main'])
    expect(ids(folded.helpers.get('main') ?? [])).toEqual(['helper'])
    const open = nestBotSidebarEntries(arranged, placements, {
      showHidden: false,
      keep: (id) => id === 'helper' || id === 'hidden'
    })
    expect(ids(open.entries)).toEqual(['main', 'helper', 'hidden'])
    const shown = nestBotSidebarEntries(arranged, placements, {
      showHidden: true,
      keep: () => false
    })
    expect(ids(shown.entries)).toEqual(['main', 'hidden'])
  })

  it('never folds a helper under a hidden main bot, even one listed because it is open', () => {
    const arranged = ['main', 'helper'].map(bot)
    const placements = { main: { hidden: true as const }, helper: { parent: 'main' } }
    const { entries, helpers } = nestBotSidebarEntries(arranged, placements, {
      showHidden: false,
      keep: (id) => id === 'main'
    })
    expect(ids(entries)).toEqual(['main', 'helper'])
    expect(helpers.size).toBe(0)
  })
})

describe('bot sidebar placements', () => {
  it('drops cleared and malformed placements so a round trip keeps only real choices', () => {
    let placements = withBotSidebarPlacement({}, 'x', { hidden: true, parent: 'y' })
    placements = withBotSidebarPlacement(placements, 'x', { hidden: false })
    placements = withBotSidebarPlacement(placements, 'z', { parent: 'z' })
    expect(placements).toEqual({ x: { parent: 'y' } })
    expect(
      normalizeBotSidebarPlacements({ ...placements, bad: 'yes', self: { parent: 'self' } })
    ).toEqual({ x: { parent: 'y' } })
    expect(withBotSidebarPlacement(placements, 'x', { parent: null })).toEqual({})
  })
})

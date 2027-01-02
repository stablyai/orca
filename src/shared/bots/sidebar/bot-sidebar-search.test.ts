import { describe, expect, it } from 'vitest'
import { createBotSidebarSearchIndex } from './bot-sidebar-search'

type Entry =
  | { kind: 'bot'; id: string; bot: { name: string; paused: boolean } }
  | { kind: 'group'; id: string; group: { name: string } }

const bot = (id: string, name: string, paused = false): Entry => ({
  kind: 'bot',
  id,
  bot: { name, paused }
})

const group = (id: string, name: string): Entry => ({
  kind: 'group',
  id,
  group: { name }
})

describe('createBotSidebarSearchIndex hidden match counts', () => {
  it('counts hidden non-paused bots and groups when filters leave them out', () => {
    const awake = bot('local/awake', 'SolaOS Awake')
    const sleeping = bot('local/sleeping', 'SolaOS Neon')
    const hiddenGroup = group('local/group', 'SolaOS Crew')
    const search = createBotSidebarSearchIndex({
      shown: [awake],
      all: [awake, sleeping, hiddenGroup],
      purposeOf: () => null
    })

    const onlyHidden = search('SolaOS Neon')
    expect(onlyHidden.matches).toEqual([])
    expect(onlyHidden.hiddenMatches).toBe(1)
    expect(onlyHidden.hiddenPausedMatches).toBe(0)

    const mixed = search('SolaOS')
    expect(mixed.matches.map((match) => match.entry.id)).toEqual(['local/awake'])
    expect(mixed.hiddenMatches).toBe(2)
    expect(mixed.hiddenPausedMatches).toBe(0)
  })

  it('tracks paused and non-paused hidden matches together and separately', () => {
    const visible = bot('local/live', 'Review Live')
    const sleeping = bot('local/sleep', 'Review Sleep')
    const paused = bot('local/paused', 'Review Old', true)
    const search = createBotSidebarSearchIndex({
      shown: [visible],
      all: [visible, sleeping, paused],
      purposeOf: () => null
    })

    const allReviews = search('Review')
    expect(allReviews.matches.map((match) => match.entry.id)).toEqual(['local/live'])
    expect(allReviews.hiddenMatches).toBe(2)
    expect(allReviews.hiddenPausedMatches).toBe(1)

    const onlyPaused = search('Review Old')
    expect(onlyPaused.matches).toEqual([])
    expect(onlyPaused.hiddenMatches).toBe(1)
    expect(onlyPaused.hiddenPausedMatches).toBe(1)

    const blank = search('   ')
    expect(blank).toEqual({ matches: [], hiddenMatches: 0, hiddenPausedMatches: 0 })
  })
})

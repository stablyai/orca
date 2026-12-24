import { describe, expect, it } from 'vitest'
import {
  filterBotTree,
  groupBotTreeWorkers,
  type BotTreeBot,
  type BotTreeDispatchIdentity
} from './bot-tree'

function dispatch(
  id: string,
  createdAt: number,
  over: Partial<BotTreeDispatchIdentity> = {}
): BotTreeDispatchIdentity {
  return {
    id,
    chainRootId: id,
    sessionId: null,
    paneKey: null,
    createdAt,
    settled: true,
    ...over
  }
}

describe('groupBotTreeWorkers', () => {
  it('lists a followed-up or reused worker once, and keeps workers sharing a workspace apart', () => {
    const groups = groupBotTreeWorkers([
      dispatch('followUp', 3, { chainRootId: 'first', sessionId: 's2' }),
      dispatch('first', 1, { sessionId: 's1' }),
      dispatch('reused', 4, { sessionId: 's2' }),
      dispatch('terminal', 2, { paneKey: 'tab:a' }),
      dispatch('terminalAgain', 5, { paneKey: 'tab:a' }),
      dispatch('neighbour', 6, { paneKey: 'tab:b' })
    ])
    expect(
      Object.fromEntries(groups.map((g) => [g.workerId, g.dispatches.map((d) => d.id)]))
    ).toEqual({
      'orca_session_id:s2': ['first', 'followUp', 'reused'],
      'tab:a': ['terminal', 'terminalAgain'],
      'tab:b': ['neighbour']
    })
  })
})

describe('filterBotTree', () => {
  it('keeps a waiting item with its idle chat, and a bot whose items went unread', () => {
    const choice = { agent: null, model: null, effort: null }
    const bot = (id: string, over: Partial<BotTreeBot>): BotTreeBot => ({
      ...choice,
      id,
      name: id,
      paused: false,
      folderWorkspaceId: id,
      homePath: null,
      current: false,
      chats: [],
      items: [],
      ...over
    })
    const waiting = bot('waiting', {
      chats: [
        {
          ...choice,
          chatId: 'c',
          title: 'Home',
          origin: 'home',
          state: 'idle',
          lastActiveAt: 0,
          itemIds: ['item:1'],
          workers: [],
          finishedHidden: 0,
          problems: []
        }
      ],
      items: [
        {
          id: 'item:1',
          number: 1,
          title: 'Review',
          status: 'waiting',
          chatId: 'c',
          prs: [],
          dispatchIds: [],
          problems: []
        }
      ]
    })
    const unread = bot('unread', { itemsUnavailable: true })
    const tree = { hostName: 'host', generatedAt: 0, bots: [waiting, unread] }
    const active = filterBotTree(tree, { active: true }).bots
    expect(active.map((b) => [b.id, b.items.map((item) => item.id), b.chats.length])).toEqual([
      ['waiting', ['item:1'], 1],
      ['unread', [], 0]
    ])
    expect(filterBotTree(tree, { orphans: true }).bots.map((b) => b.id)).toEqual(['unread'])
  })
})

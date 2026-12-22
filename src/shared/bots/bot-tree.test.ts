import { describe, expect, it } from 'vitest'
import { groupBotTreeWorkers, type BotTreeDispatchIdentity } from './bot-tree'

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

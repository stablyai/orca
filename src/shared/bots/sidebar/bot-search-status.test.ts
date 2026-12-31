import { expect, it } from 'vitest'
import { botLatestTurnFailed, botSearchStatuses, type BotSearchStatus } from './bot-search-status'
import { createBotSidebarSearchIndex } from './bot-sidebar-search'

const bot = (id: string, name: string, paused = false) => ({
  kind: 'bot' as const,
  id,
  bot: { name, paused }
})
const reviewer = bot('1', 'Reviewer')
const builder = bot('2', 'Build reviewer')
const docs = bot('3', 'Docs')
const oldReviewer = bot('4', 'Old reviewer', true)

const search = createBotSidebarSearchIndex({
  shown: [reviewer, builder, docs],
  all: [reviewer, builder, docs, oldReviewer],
  purposeOf: () => null
})
const only =
  (...ids: string[]) =>
  (entry: { id: string }) =>
    ids.includes(entry.id)
const run = (query: string, accepts?: (entry: { id: string }) => boolean) => {
  const { matches, hiddenPausedMatches } = search(query, undefined, accepts)
  return { ids: matches.map(({ entry }) => entry.id), hiddenPausedMatches }
}

it('lists what the filter accepts without a query, and nothing when there is neither', () => {
  expect(run('')).toEqual({ ids: [], hiddenPausedMatches: 0 })
  expect(run('', only('2', '3'))).toEqual({ ids: ['2', '3'], hiddenPausedMatches: 0 })
  expect(run('', only('4'))).toEqual({ ids: [], hiddenPausedMatches: 1 })
})

it('narrows a query, and the paused bots it reports as hidden, to what the filter accepts', () => {
  expect(run('reviewer')).toEqual({ ids: ['1', '2'], hiddenPausedMatches: 1 })
  expect(run('reviewer', only('2', '3'))).toEqual({ ids: ['2'], hiddenPausedMatches: 0 })
  expect(run('reviewer', only('3', '4'))).toEqual({ ids: [], hiddenPausedMatches: 1 })
})

it.each<[Parameters<typeof botSearchStatuses>[0], BotSearchStatus[]]>([
  [{ status: 'permission', paused: false, failed: false, hostDown: false }, ['needsYou']],
  [{ status: 'working', paused: false, failed: false, hostDown: false }, ['working']],
  [{ status: 'inactive', paused: false, failed: false, hostDown: false }, ['idle']],
  [{ status: 'inactive', paused: true, failed: false, hostDown: false }, ['paused']],
  [{ status: 'inactive', paused: false, failed: true, hostDown: false }, ['failed']],
  // Trying again, so the old failure is over.
  [{ status: 'working', paused: false, failed: true, hostDown: false }, ['working']],
  // Still finishing its turn, so both filters find it.
  [{ status: 'working', paused: true, failed: false, hostDown: false }, ['working', 'paused']],
  // The last known status of a disconnected host must not read as live.
  [{ status: 'working', paused: false, failed: false, hostDown: true }, []],
  [{ status: 'working', paused: true, failed: false, hostDown: true }, ['paused']]
])('reads %o as %o', (input, expected) => {
  expect(botSearchStatuses(input)).toEqual(expected)
})

it('takes a bot as failed only while its newest turn is the failed one', () => {
  const turn = (updatedAt: number, outcome: 'failure' | 'success', stateStartedAt = updatedAt) => ({
    state: 'done' as const,
    updatedAt,
    stateStartedAt,
    mainAgent: { state: 'done' as const, outcome }
  })
  expect(botLatestTurnFailed(undefined, [])).toBe(false)
  expect(botLatestTurnFailed(turn(1, 'failure'), [])).toBe(true)
  expect(botLatestTurnFailed(turn(1, 'failure'), [turn(2, 'success')])).toBe(false)
  expect(botLatestTurnFailed(turn(1, 'success'), [turn(2, 'failure')])).toBe(true)
  expect(botLatestTurnFailed(turn(1, 'failure'), [{ state: 'working', stateStartedAt: 0.5 }])).toBe(
    false
  )
  expect(botLatestTurnFailed(undefined, [turn(2, 'failure')], 3)).toBe(false)
  // A reconnect restamps `updatedAt` on a thread that failed before the Chat began.
  expect(botLatestTurnFailed(undefined, [turn(4, 'failure', 2)], 3)).toBe(false)
  expect(botLatestTurnFailed(turn(3, 'success'), [turn(4, 'failure', 2)])).toBe(false)
})

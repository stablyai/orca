import { expect, it } from 'vitest'
import {
  botLatestTurn,
  botSearchStatuses,
  restsOnFailedTurn,
  type BotSearchStatus,
  type BotSearchStatusInput
} from './bot-search-status'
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

const state = (input: Partial<BotSearchStatusInput>): BotSearchStatusInput => ({
  status: 'inactive',
  paused: false,
  failed: false,
  hostDown: false,
  itemsNeedYou: false,
  workerStatuses: [],
  ...input
})

it.each<[Partial<BotSearchStatusInput>, BotSearchStatus[]]>([
  [{ status: 'permission' }, ['needsYou']],
  [{ status: 'working' }, ['working']],
  [{}, ['idle']],
  [{ paused: true }, ['paused']],
  [{ failed: true }, ['failed']],
  // Its home is quiet, but the owner still has to answer.
  [{ itemsNeedYou: true }, ['needsYou']],
  [{ workerStatuses: ['inactive', 'permission'] }, ['needsYou']],
  [{ workerStatuses: ['failed', 'monitoring'] }, ['working']],
  // A paused bot's row leaves these out.
  [{ paused: true, itemsNeedYou: true, workerStatuses: ['working'] }, ['paused']],
  // Still finishing its turn, so both filters find it.
  [{ status: 'working', paused: true }, ['working', 'paused']],
  // The last known status of a disconnected host must not read as live.
  [{ status: 'working', hostDown: true }, []],
  [{ status: 'working', paused: true, hostDown: true }, ['paused']]
])('reads %o as %o', (input, expected) => {
  expect(botSearchStatuses(state(input))).toEqual(expected)
})

it('hides a failed bot only while nothing of it runs or waits on the owner', () => {
  expect(restsOnFailedTurn(state({ failed: true }))).toBe(true)
  expect(restsOnFailedTurn(state({ failed: true, workerStatuses: ['failed', 'done'] }))).toBe(true)
  expect(restsOnFailedTurn(state({ failed: true, workerStatuses: ['failed', 'working'] }))).toBe(
    false
  )
  expect(restsOnFailedTurn(state({ failed: true, status: 'working' }))).toBe(false)
  expect(restsOnFailedTurn(state({ failed: true, itemsNeedYou: true }))).toBe(false)
  expect(restsOnFailedTurn(state({}))).toBe(false)
  expect(restsOnFailedTurn(state({ failed: true, hostDown: true }))).toBe(false)
})

it('takes a bot as failed only while its newest turn is the failed one', () => {
  const turn = (updatedAt: number, outcome: 'failure' | 'success', stateStartedAt = updatedAt) => ({
    state: 'done' as const,
    updatedAt,
    stateStartedAt,
    mainAgent: { state: 'done' as const, outcome }
  })
  const failed = (...input: Parameters<typeof botLatestTurn>) => botLatestTurn(...input).failed
  expect(failed(undefined, [])).toBe(false)
  expect(failed(turn(1, 'failure'), [])).toBe(true)
  expect(failed(turn(1, 'failure'), [turn(2, 'success')])).toBe(false)
  expect(failed(turn(1, 'success'), [turn(2, 'failure')])).toBe(true)
  expect(failed(turn(1, 'failure'), [{ state: 'working', stateStartedAt: 0.5 }])).toBe(false)
  expect(failed(undefined, [turn(2, 'failure')], 3)).toBe(false)
  // A reconnect restamps `updatedAt` on a thread that failed before the Chat began.
  expect(failed(undefined, [turn(4, 'failure', 2)], 3)).toBe(false)
  expect(failed(turn(3, 'success'), [turn(4, 'failure', 2)])).toBe(false)
  // Opening an empty side chat is not a turn.
  expect(failed(turn(1, 'failure'), [{ ...turn(2, 'success'), sessionBoundary: true }])).toBe(true)
  // The main agent failed while its subagent still runs.
  expect(botLatestTurn({ ...turn(1, 'failure'), state: 'working' }, [])).toEqual({
    failed: true,
    running: true
  })
})

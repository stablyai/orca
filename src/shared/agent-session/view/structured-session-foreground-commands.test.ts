import { expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalToolCallState
} from '../journal/agent-session-journal-types'
import {
  codexPrimaryCommandTaskId,
  structuredSessionForegroundCommands,
  structuredSessionRunningCommands
} from './structured-session-foreground-commands'
import { structuredSessionBackgroundTasksView } from './structured-session-background-tasks-view'

let sequence = 0
function item(
  itemId: string,
  body: AgentJournalRenderItem['body'],
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1_000 + sequence,
    body,
    turnScope: { kind: 'turn', turnItemId: 'turn-2' },
    ...extra
  }
}

const call = (
  callId: string | undefined,
  name: string,
  input: unknown,
  state: AgentJournalToolCallState = 'running'
): AgentJournalRenderItem['body'] => ({
  kind: 'tool-call',
  name,
  input,
  state,
  ...(callId ? { callId } : {})
})

const earlierTurn = { turnScope: { kind: 'turn' as const, turnItemId: 'turn-1' } }
const rows = [
  item('turn-1', { kind: 'turn', turnId: 't1', state: 'completed' }, earlierTurn),
  // Never settled in an earlier turn (crash): never this turn's command.
  item('stale', call('c0', 'Bash', { command: 'sleep 9' }), earlierTurn),
  item('turn-2', { kind: 'turn', turnId: 't2', state: 'running' }),
  item('build', call('c1', 'Bash', { command: 'pnpm build', description: 'Build the app' })),
  item('read', call('c2', 'Read', { file_path: 'a.ts' })),
  item('done', call('c3', 'Bash', { command: 'ls' }, 'completed')),
  item('sub', call('c4', 'Bash', { command: 'pnpm lint' }), { agentId: 'sub-1' }),
  item('noid', call(undefined, 'Bash', { command: 'pwd' })),
  item('exec', call('c5', 'exec_command', { cmd: 'pnpm test' }))
]

it('lists only the main agent’s running shell calls in the live turn, oldest first', () => {
  const found = structuredSessionRunningCommands(rows, 't2', 'turn-2').running
  expect(found.map((command) => [command.id, command.title, command.titleIsCommand])).toEqual([
    ['c1', 'Build the app', false],
    ['c5', 'pnpm test', true]
  ])
  // Older hosts name no turn record; the turn row itself still bounds the walk.
  expect(structuredSessionRunningCommands(rows, 't2').running.map((command) => command.id)).toEqual(
    ['c1', 'c5']
  )
})

it('lists nothing once the turn has ended, even for a call the provider never settled', () => {
  expect(structuredSessionRunningCommands(rows, null, 'turn-2')).toBe(
    structuredSessionRunningCommands([], null)
  )
  expect(structuredSessionRunningCommands(rows, null).running).toEqual([])
})

it('stops at the first loaded row when the turn’s start is not loaded', () => {
  expect(structuredSessionRunningCommands(rows.slice(3), 't2', 'turn-2').running).toHaveLength(2)
})

it('lists a Codex command once: from its journal row, never also from the roster', () => {
  const roster = {
    state: 'monitoring' as const,
    tasks: [
      { id: codexPrimaryCommandTaskId('c5'), kind: 'command' as const, state: 'working' as const }
    ]
  }
  const source = { items: rows }
  const view = structuredSessionBackgroundTasksView(
    roster,
    't2',
    structuredSessionForegroundCommands(roster, source)
  )
  expect(view.tasks).toEqual([])
  expect(view.show).toBe(false)
  expect(
    structuredSessionRunningCommands(rows, 't2', 'turn-2').running.filter(
      (command) => command.id === 'c5'
    )
  ).toHaveLength(1)
})

it('drops a Claude command once its background task is listed, before the call returns', () => {
  const task = {
    type: 'background-task' as const,
    taskId: 'task-1',
    kind: 'command' as const,
    label: 'Build the app',
    state: 'working' as const,
    parentToolUseId: 'c1'
  }
  const listed = [
    ...rows,
    item('task', { kind: 'message', role: 'assistant', blocks: [task] }, { agentId: 'task-1' })
  ]
  const found = structuredSessionRunningCommands(listed, 't2', 'turn-2')
  expect(found.running.map((command) => command.id)).toEqual(['c5'])
  expect(found.moved).toEqual(new Set(['c1']))
  // Nothing left running: the shared empty list, so the island's grace is not re-armed.
  const alone = listed.filter((row) => row.itemId !== 'exec')
  expect(structuredSessionRunningCommands(alone, 't2', 'turn-2').running).toBe(
    structuredSessionRunningCommands([], null).running
  )
})

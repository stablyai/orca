import { expect, it } from 'vitest'
import {
  structuredSessionBackgroundTasksHoldWork,
  structuredSessionBackgroundTasksView
} from './structured-session-background-tasks-view'

it('does not offer provider Stop for an orchestration-only roster', () => {
  const view = structuredSessionBackgroundTasksView(
    {
      state: 'monitoring',
      workerDock: { revision: 'epoch:1', open: true },
      children: [],
      supportsStopAll: true
    },
    null
  )
  expect(view.offersStopAll).toBe(false)
})

it('retains untargeted Stop for unlisted provider work during a turn', () => {
  const view = structuredSessionBackgroundTasksView(
    {
      state: 'monitoring',
      incomplete: true,
      children: [],
      supportsStopAll: true
    },
    'turn-1'
  )
  expect(view.offersStopAll).toBe(true)
})

it('counts live child work as held work, but not a worker-dock marker alone', () => {
  const dockOnly = {
    state: 'monitoring' as const,
    workerDock: { revision: 'epoch:2', open: false },
    children: []
  }
  expect(structuredSessionBackgroundTasksHoldWork(dockOnly)).toBe(false)
  expect(
    structuredSessionBackgroundTasksHoldWork({
      ...dockOnly,
      children: [
        {
          id: 'child-1',
          kind: 'agent',
          state: 'working',
          membership: 'live',
          firstObservedAt: 1,
          observedAt: 1,
          stoppable: true,
          invocation: { invocationId: 'invocation-1', generation: 1 }
        }
      ]
    })
  ).toBe(true)
})

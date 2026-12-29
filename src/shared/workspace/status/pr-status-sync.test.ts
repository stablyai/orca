import { expect, it } from 'vitest'
import { DEFAULT_WORKSPACE_STATUSES } from './workspace-status-defaults'
import { planPRStatusSync, type PRStatusSyncRow } from './pr-status-sync'

const row = (overrides: Partial<PRStatusSyncRow>): PRStatusSyncRow => ({
  worktreeId: 'w',
  status: 'in-progress',
  syncedLane: undefined,
  lane: null,
  ...overrides
})

it('moves a card only when its PR lane changes, so a manual move stands until then', () => {
  expect(planPRStatusSync([row({ lane: 'done' })], DEFAULT_WORKSPACE_STATUSES)).toEqual([
    { worktreeId: 'w', prStatusSyncLane: 'done', workspaceStatus: 'completed' }
  ])
  // The user dragged the merged workspace back to In progress; the same lane changes nothing.
  expect(
    planPRStatusSync(
      [row({ status: 'in-progress', syncedLane: 'done', lane: 'done' })],
      DEFAULT_WORKSPACE_STATUSES
    )
  ).toEqual([])
  expect(
    planPRStatusSync(
      [row({ status: 'todo', syncedLane: 'in-progress', lane: 'in-review' })],
      DEFAULT_WORKSPACE_STATUSES
    )
  ).toEqual([{ worktreeId: 'w', prStatusSyncLane: 'in-review', workspaceStatus: 'in-review' }])
  // Closed without merge only records the lane, so a reopen still counts as a change.
  expect(
    planPRStatusSync(
      [row({ status: 'in-review', syncedLane: 'in-review', lane: 'closed' })],
      DEFAULT_WORKSPACE_STATUSES
    )
  ).toEqual([{ worktreeId: 'w', prStatusSyncLane: 'closed' }])
})

it('never writes a column the host does not have, and never acts without a PR', () => {
  const noDone = DEFAULT_WORKSPACE_STATUSES.filter((status) => status.id !== 'completed')
  expect(planPRStatusSync([row({ lane: 'done' }), row({ worktreeId: 'x' })], noDone)).toEqual([
    { worktreeId: 'w', prStatusSyncLane: 'done' }
  ])
})

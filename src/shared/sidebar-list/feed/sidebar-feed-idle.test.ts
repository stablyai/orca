import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { feedRowIdleMs, liveActivityWhileHeld } from './sidebar-feed-idle'

const DAY = 86_400_000
const NOW = 100 * DAY

function row(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'w1',
    repoId: 'repo',
    hostId: 'local',
    path: '/repo/w1',
    head: 'abc1234',
    branch: 'refs/heads/w1',
    isBare: false,
    isMainWorktree: false,
    displayName: 'w1',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW - 8 * DAY,
    ...overrides
  }
}

it('measures a feed row from its newest activity or host-qualified visit, and keeps pinned rows', () => {
  const noActivity = new Map()
  const visited = row()
  const extras = {
    inactiveWorkspaceNow: NOW,
    lastVisitedAtByWorktreeId: { [getWorktreeHostIdentity(visited)]: NOW - DAY }
  }

  expect(feedRowIdleMs(row(), {}, noActivity)).toBeNull()
  expect(feedRowIdleMs(visited, extras, noActivity)).toBe(DAY)
  expect(
    feedRowIdleMs(row({ isPinned: true }), { inactiveWorkspaceNow: NOW }, noActivity)
  ).toBeNull()
})

it('keeps a row whose agent is unfinished even after its status went stale', () => {
  const extras = { inactiveWorkspaceNow: NOW, worktreeIdsWithUnfinishedAgent: new Set(['w1']) }

  expect(feedRowIdleMs(row(), extras, new Map())).toBeNull()
})

it('measures from live activity while the recency hold keeps an older time', () => {
  const held = row()
  const extras = {
    inactiveWorkspaceNow: NOW,
    liveLastActivityAtByIdentity: new Map([[getWorktreeHostIdentity(held), NOW - DAY]])
  }

  expect(feedRowIdleMs(held, extras, new Map())).toBe(DAY)
})

it('looks up live activity only while the recency hold replaced the index', () => {
  const live = { worktrees: [row({ lastActivityAt: NOW - DAY })] }
  const held = { worktrees: [row()] }

  expect(liveActivityWhileHeld(live, live)).toBeUndefined()
  expect(liveActivityWhileHeld(live, held)?.get(getWorktreeHostIdentity(row()))).toBe(NOW - DAY)
})

import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { feedRowIdleMs } from './sidebar-feed-idle'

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

import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { Worktree } from '../worktree/types'
import { filterWorkspaceRows, NO_WORKSPACE_ROW_FILTERS } from './workspace-row-filters'

const worktree = (id: string, repoId: string, hostId: ExecutionHostId): Worktree => ({
  id,
  repoId,
  hostId,
  path: `/wt/${id}`,
  branch: `refs/heads/${id}`,
  head: 'abc',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: id,
  sortOrder: 0,
  lastActivityAt: 0
})

const facts = {
  isArchived: () => false,
  isInHiddenProject: () => false,
  isProjectHidden: () => false,
  isFolderWorkspace: () => false,
  repoId: (row: Worktree) => row.repoId,
  hostId: (row: Worktree) => row.hostId ?? 'local',
  isOtherClient: () => false,
  isDefaultBranch: () => false,
  isAutomationCreated: () => false,
  isCliCreated: () => false,
  isDetachedHead: () => false,
  isMainWorktree: () => false,
  isSleeping: () => false
}

describe('filterRepoIds', () => {
  it('keeps paired-host worktrees when the filter only names local repo ids', () => {
    const rows = [
      worktree('local-a', 'local-repo-a', 'local'),
      worktree('remote-a', 'runtime-repo-x', 'runtime:env-1' as ExecutionHostId)
    ]
    const filtered = filterWorkspaceRows(
      rows,
      { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['local-repo-a'] },
      facts
    )
    expect(filtered.map((row) => row.id)).toEqual(['local-a', 'remote-a'])
  })

  it('still hides local worktrees outside the project filter', () => {
    const rows = [
      worktree('local-a', 'local-repo-a', 'local'),
      worktree('local-b', 'local-repo-b', 'local')
    ]
    const filtered = filterWorkspaceRows(
      rows,
      { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['local-repo-a'] },
      facts
    )
    expect(filtered.map((row) => row.id)).toEqual(['local-a'])
  })
})
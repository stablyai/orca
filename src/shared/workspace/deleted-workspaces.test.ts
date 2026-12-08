import { describe, expect, it } from 'vitest'
import {
  collectDeletedWorkspaceEntries,
  DEFAULT_DELETED_WORKSPACES_LIMIT,
  DELETED_WORKSPACES_LIMIT_OPTIONS,
  isSoftDeletedWorkspace,
  resolveDeletedWorkspacesLimit,
  selectOverflowDeletedWorkspaces
} from './deleted-workspaces'
import type { Worktree } from '../worktree/types'
import type { Repo } from '../repository/repo-types'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'

function makeWorktree(overrides: Partial<Worktree> & { id: string }): Worktree {
  return {
    repoId: 'repo-1',
    path: `/tmp/${overrides.id}`,
    head: 'abc123',
    branch: `refs/heads/${overrides.id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeFolderWorkspace(
  overrides: Partial<FolderWorkspace> & { id: string }
): FolderWorkspace {
  return {
    projectGroupId: 'group-1',
    name: overrides.id,
    folderPath: `/tmp/folders/${overrides.id}`,
    connectionId: null,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

describe('deleted-workspaces', () => {
  it('only classifies archived rows with finite deletedAt as soft-deleted', () => {
    expect(isSoftDeletedWorkspace({ isArchived: true, deletedAt: 1700000000000 })).toBe(true)
    expect(isSoftDeletedWorkspace({ isArchived: true })).toBe(false)
    expect(isSoftDeletedWorkspace({ isArchived: true, deletedAt: null })).toBe(false)
    expect(isSoftDeletedWorkspace({ isArchived: false, deletedAt: 1700000000000 })).toBe(false)
    expect(isSoftDeletedWorkspace({ isArchived: true, deletedAt: Number.NaN })).toBe(false)
  })

  it('collects git and folder workspaces newest-first and excludes main worktrees', () => {
    const repos = [{ id: 'repo-1', displayName: 'orca', path: '/tmp/orca' } as Repo]
    const projectGroups = [{ id: 'group-1', name: 'bidchex-repos' } as ProjectGroup]
    const entries = collectDeletedWorkspaceEntries({
      repos,
      projectGroups,
      worktrees: [
        makeWorktree({ id: 'wt-main', isMainWorktree: true, isArchived: true, deletedAt: 9999 }),
        makeWorktree({ id: 'wt-old', isArchived: true, deletedAt: 1000 }),
        makeWorktree({ id: 'wt-active', isArchived: false }),
        makeWorktree({ id: 'wt-new', isArchived: true, deletedAt: 3000 })
      ],
      folderWorkspaces: [
        makeFolderWorkspace({ id: 'f-mid', isArchived: true, deletedAt: 2000 }),
        makeFolderWorkspace({ id: 'f-active', isArchived: false })
      ]
    })

    expect(entries.map((entry) => entry.id)).toEqual(['wt-new', 'folder:f-mid', 'wt-old'])
    expect(entries[0]).toMatchObject({ kind: 'worktree', projectName: 'orca', isFolder: false })
    expect(entries[1]).toMatchObject({
      kind: 'folder',
      folderWorkspaceId: 'f-mid',
      projectName: 'bidchex-repos',
      isFolder: true
    })
  })

  it('resolves valid retention limits and defaults invalid values to 50', () => {
    for (const option of DELETED_WORKSPACES_LIMIT_OPTIONS) {
      expect(resolveDeletedWorkspacesLimit(option)).toBe(option)
    }
    expect(resolveDeletedWorkspacesLimit(undefined)).toBe(DEFAULT_DELETED_WORKSPACES_LIMIT)
    expect(resolveDeletedWorkspacesLimit(25)).toBe(DEFAULT_DELETED_WORKSPACES_LIMIT)
    expect(resolveDeletedWorkspacesLimit('50')).toBe(DEFAULT_DELETED_WORKSPACES_LIMIT)
  })

  it('evicts oldest entries first once past the configured limit', () => {
    const worktrees = Array.from({ length: DEFAULT_DELETED_WORKSPACES_LIMIT + 3 }, (_, index) =>
      makeWorktree({
        id: `wt-${index + 1}`,
        isArchived: true,
        deletedAt: 1000 + index * 10
      })
    )
    const entries = collectDeletedWorkspaceEntries({
      repos: [],
      projectGroups: [],
      worktrees,
      folderWorkspaces: []
    })

    expect(selectOverflowDeletedWorkspaces(entries).map((entry) => entry.id)).toEqual([
      'wt-1',
      'wt-2',
      'wt-3'
    ])
    expect(selectOverflowDeletedWorkspaces(entries, 10)).toHaveLength(
      DEFAULT_DELETED_WORKSPACES_LIMIT - 7
    )
    expect(
      selectOverflowDeletedWorkspaces(entries.slice(0, DEFAULT_DELETED_WORKSPACES_LIMIT))
    ).toEqual([])
  })

  it('qualifies folder project-group lookups by host when local and remote groups share an id', () => {
    const projectGroups = [
      { id: 'group-1', name: 'Local Group', executionHostId: 'local' } as ProjectGroup,
      { id: 'group-1', name: 'Remote Group', executionHostId: 'runtime:env-1' } as ProjectGroup
    ]
    const entries = collectDeletedWorkspaceEntries({
      repos: [],
      projectGroups,
      worktrees: [],
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'f-local',
          projectGroupId: 'group-1',
          executionHostId: 'local',
          isArchived: true,
          deletedAt: 2000
        }),
        makeFolderWorkspace({
          id: 'f-remote',
          projectGroupId: 'group-1',
          executionHostId: 'runtime:env-1',
          isArchived: true,
          deletedAt: 1000
        })
      ]
    })

    expect(entries).toMatchObject([
      { kind: 'folder', folderWorkspaceId: 'f-local', projectName: 'Local Group' },
      { kind: 'folder', folderWorkspaceId: 'f-remote', projectName: 'Remote Group' }
    ])
  })
})

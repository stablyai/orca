import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import { NO_HIDDEN_PROJECTS } from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import { getEmptyProjectPlaceholderRepos } from './empty-project-placeholder-repos'

const repo = {
  id: 'repo',
  path: '/projects/repo',
  displayName: 'repo',
  badgeColor: '#000000',
  addedAt: 0,
  projectGroupId: null
} satisfies Repo

const worktree = {
  id: 'worktree',
  repoId: repo.id,
  path: '/projects/repo/worktree',
  head: 'HEAD',
  branch: 'main',
  isBare: false,
  isMainWorktree: false,
  displayName: 'worktree',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
} satisfies Worktree

describe('getEmptyProjectPlaceholderRepos', () => {
  const bareStore: Worktree = { ...worktree, id: 'bare', isBare: true, isMainWorktree: true }
  const placeholders = (
    listed: Worktree[],
    visibleWorktrees: Worktree[],
    {
      projectGroupId = null,
      swept = false,
      hideFolderRootWorkspaces = false
    }: { projectGroupId?: string | null; swept?: boolean; hideFolderRootWorkspaces?: boolean } = {}
  ): Set<string> =>
    new Set(
      getEmptyProjectPlaceholderRepos({
        groupBy: 'repo',
        repos: [{ ...repo, projectGroupId }],
        worktreesByRepo: { [repo.id]: listed },
        visibleWorktrees,
        filterRepoIds: [],
        sweepsSleepingMainWorktrees: swept,
        hideDefaultBranchWorkspace: false,
        hideFolderRootWorkspaces,
        repoOf: () => undefined,
        hiddenProjects: NO_HIDDEN_PROJECTS
      }).keys()
    )

  it('keeps a project listed once whether its bare store is unused, open or beside a checkout', () => {
    expect(placeholders([bareStore], [])).toEqual(new Set(['repo']))
    expect(placeholders([bareStore, worktree], [])).toEqual(new Set(['repo']))
    expect(placeholders([bareStore], [bareStore])).toEqual(new Set())
    expect(placeholders([bareStore, worktree], [worktree])).toEqual(new Set())
  })

  it('lists a bare project only through its Project Group when sleeping main worktrees are swept', () => {
    expect(placeholders([bareStore], [], { swept: true })).toEqual(new Set())
    expect(placeholders([bareStore, worktree], [], { swept: true })).toEqual(new Set())
    expect(placeholders([bareStore], [], { swept: true, projectGroupId: 'group' })).toEqual(
      new Set(['repo'])
    )
  })

  it('gives a hidden default branch its listed host, whatever another host has', () => {
    const local: Repo = { ...repo, executionHostId: 'local' }
    const remote: Repo = { ...repo, executionHostId: 'ssh:box' }
    const main: Worktree = { ...worktree, id: 'main', hostId: 'local', isMainWorktree: true }
    const remoteMain: Worktree = { ...main, hostId: 'ssh:box' }
    const remoteFeature: Worktree = { ...worktree, id: 'feature', hostId: 'ssh:box' }
    const registrations = (repos: Repo[], listed: Worktree[]): Repo[] => [
      ...getEmptyProjectPlaceholderRepos({
        groupBy: 'repo',
        repos,
        worktreesByRepo: { [repo.id]: listed },
        visibleWorktrees: [],
        filterRepoIds: [],
        sweepsSleepingMainWorktrees: false,
        hideDefaultBranchWorkspace: true,
        hideFolderRootWorkspaces: false,
        repoOf: ({ hostId }) => (hostId === 'local' ? local : remote),
        hiddenProjects: NO_HIDDEN_PROJECTS
      }).values()
    ]
    expect(registrations([local], [main, remoteMain, remoteFeature])).toEqual([local])
    expect(registrations([remote], [main, remoteMain, remoteFeature])).toEqual([])
    expect(registrations([local, remote], [main, remoteMain, remoteFeature])).toEqual([])
    expect(registrations([local], [remoteMain])).toEqual([])
  })

  it('keeps a folder project header when Hide folder roots hides its only workspace', () => {
    const folderRepo: Repo = { ...repo, id: 'folder', kind: 'folder' }
    const folderRoot: Worktree = {
      ...worktree,
      id: 'folder::/projects/folder',
      repoId: 'folder',
      branch: '',
      head: '',
      isMainWorktree: true
    }
    const sibling: Worktree = {
      ...worktree,
      id: 'folder::/projects/folder::workspace:11111111-1111-1111-1111-111111111111',
      repoId: 'folder',
      branch: '',
      head: '',
      isMainWorktree: false
    }
    const registrations = (
      listed: Worktree[],
      visible: Worktree[],
      extra?: { swept?: boolean; isSleeping?: (worktree: Worktree) => boolean }
    ): Repo[] => [
      ...getEmptyProjectPlaceholderRepos({
        groupBy: 'repo',
        repos: [folderRepo],
        worktreesByRepo: { folder: listed },
        visibleWorktrees: visible,
        filterRepoIds: [],
        sweepsSleepingMainWorktrees: extra?.swept ?? false,
        hideDefaultBranchWorkspace: false,
        hideFolderRootWorkspaces: true,
        isSleeping: extra?.isSleeping,
        repoOf: () => folderRepo,
        hiddenProjects: NO_HIDDEN_PROJECTS
      }).values()
    ]
    expect(registrations([folderRoot], [])).toEqual([folderRepo])
    expect(registrations([folderRoot, sibling], [])).toEqual([])
    expect(registrations([folderRoot, sibling], [sibling])).toEqual([])
    expect(registrations([folderRoot], [], { swept: true, isSleeping: () => false })).toEqual([
      folderRepo
    ])
    expect(registrations([folderRoot], [], { swept: true, isSleeping: () => true })).toEqual([])
  })

  it('adds no placeholder for a filtered-out project with a main checkout', () => {
    expect(placeholders([worktree], [])).toEqual(new Set())
  })
})

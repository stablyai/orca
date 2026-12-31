import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import { NO_HIDDEN_PROJECTS } from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import { getEmptyProjectPlaceholderRepoIds } from './empty-project-placeholder-repos'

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

describe('getEmptyProjectPlaceholderRepoIds', () => {
  const bareStore: Worktree = { ...worktree, id: 'bare', isBare: true, isMainWorktree: true }
  const placeholders = (
    listed: Worktree[],
    visibleWorktrees: Worktree[],
    {
      projectGroupId = null,
      swept = false
    }: { projectGroupId?: string | null; swept?: boolean } = {}
  ): Set<string> =>
    getEmptyProjectPlaceholderRepoIds({
      groupBy: 'repo',
      repos: [{ ...repo, projectGroupId }],
      worktreesByRepo: { [repo.id]: listed },
      visibleWorktrees,
      filterRepoIds: [],
      sweepsSleepingMainWorktrees: swept,
      hideDefaultBranchWorkspace: false,
      hiddenProjects: NO_HIDDEN_PROJECTS
    })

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

  it('adds no placeholder for a filtered-out project with a main checkout', () => {
    expect(placeholders([worktree], [])).toEqual(new Set())
  })
})

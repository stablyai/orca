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
  const placeholders = (listed: Worktree[], visibleWorktrees: Worktree[]): Set<string> =>
    getEmptyProjectPlaceholderRepoIds({
      groupBy: 'repo',
      repos: [repo],
      worktreesByRepo: { [repo.id]: listed },
      visibleWorktrees,
      filterRepoIds: [],
      hiddenProjects: NO_HIDDEN_PROJECTS
    })

  it('keeps a project listed once whether its bare store is unused, open or beside a checkout', () => {
    expect(placeholders([bareStore], [])).toEqual(new Set(['repo']))
    expect(placeholders([bareStore, worktree], [])).toEqual(new Set(['repo']))
    expect(placeholders([bareStore], [bareStore])).toEqual(new Set())
    expect(placeholders([bareStore, worktree], [worktree])).toEqual(new Set())
  })

  it('adds no placeholder for a filtered-out project with a main checkout', () => {
    expect(placeholders([worktree], [])).toEqual(new Set())
  })
})

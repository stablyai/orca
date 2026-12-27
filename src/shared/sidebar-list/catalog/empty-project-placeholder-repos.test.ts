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
  it('keeps an ungrouped Project section when only a bare store remains', () => {
    const bareStore: Worktree = { ...worktree, id: 'bare', isBare: true }

    const placeholderRepoIds = getEmptyProjectPlaceholderRepoIds({
      groupBy: 'repo',
      repos: [repo],
      worktreesByRepo: { [repo.id]: [bareStore] },
      visibleWorktrees: [],
      filterRepoIds: [],
      hiddenProjects: NO_HIDDEN_PROJECTS
    })

    expect(placeholderRepoIds).toEqual(new Set([repo.id]))
  })

  it('does not add a placeholder when the project has a non-bare worktree', () => {
    const checkout: Worktree = { ...worktree, id: 'checkout', isBare: false }

    const placeholderRepoIds = getEmptyProjectPlaceholderRepoIds({
      groupBy: 'repo',
      repos: [repo],
      worktreesByRepo: { [repo.id]: [checkout] },
      visibleWorktrees: [checkout],
      filterRepoIds: [],
      hiddenProjects: NO_HIDDEN_PROJECTS
    })

    expect(placeholderRepoIds.has(repo.id)).toBe(false)
  })
})

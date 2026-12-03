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
} as Repo

describe('getEmptyProjectPlaceholderRepoIds', () => {
  it('keeps an ungrouped Project section when only a bare store remains', () => {
    const bareStore = { id: 'bare', repoId: repo.id, isBare: true } as Worktree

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
    const checkout = { id: 'checkout', repoId: repo.id, isBare: false } as Worktree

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

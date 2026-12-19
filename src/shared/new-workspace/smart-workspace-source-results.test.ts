import { describe, expect, it } from 'vitest'
import { REPO_SEARCH_REFS_MAX_LIMIT } from '../git/refs/repo-search-limits'
import type { BaseRefSearchResult } from '../repository/repo-types'
import {
  buildSmartWorkspaceSourceRows,
  getBranchSearchRequest
} from './smart-workspace-source-results'

function buildBranchRows(
  branches: BaseRefSearchResult[],
  options: {
    excludedBranchNames?: ReadonlySet<string>
    value?: string
    mode?: 'branches' | 'smart'
    resultLimit?: number
  } = {}
) {
  return buildSmartWorkspaceSourceRows({
    branches,
    excludedBranchNames: options.excludedBranchNames,
    githubItems: [],
    gitlabAvailable: false,
    gitlabItems: [],
    linearAvailable: false,
    linearIssues: [],
    mode: options.mode ?? 'branches',
    resultLimit: options.resultLimit ?? 12,
    value: options.value ?? ''
  })
}

describe('getBranchSearchRequest', () => {
  it('over-fetches by excludedCount and caps at REPO_SEARCH_REFS_MAX_LIMIT', () => {
    expect(
      getBranchSearchRequest({
        disabled: false,
        textOnly: false,
        mode: 'branches',
        selectedRepoId: 'repo-1',
        query: 'feat',
        limit: 12,
        excludedCount: 30
      })
    ).toEqual({ repoId: 'repo-1', query: 'feat', limit: 42 })

    expect(
      getBranchSearchRequest({
        disabled: false,
        textOnly: false,
        mode: 'branches',
        selectedRepoId: 'repo-1',
        query: '',
        limit: 12,
        excludedCount: 5_000
      })
    ).toEqual({ repoId: 'repo-1', query: '', limit: REPO_SEARCH_REFS_MAX_LIMIT })
  })
})

describe('buildSmartWorkspaceSourceRows branch filtering', () => {
  it('drops local refs/heads checked out in other worktrees while keeping refs/remotes rows', () => {
    const rows = buildBranchRows(
      [
        { refName: 'refs/heads/feat/busy', localBranchName: 'feat/busy' },
        { refName: 'refs/remotes/origin/feat/busy', localBranchName: 'feat/busy' },
        { refName: 'refs/heads/feat/free', localBranchName: 'feat/free' }
      ],
      { excludedBranchNames: new Set(['feat/busy']) }
    )

    expect(rows.map((row) => (row.kind === 'branch' ? row.refName : row.kind))).toEqual([
      'refs/remotes/origin/feat/busy',
      'refs/heads/feat/free'
    ])
  })

  it('returns an empty list when all returned local branches are busy', () => {
    const rows = buildBranchRows(
      [
        { refName: 'refs/heads/main', localBranchName: 'main' },
        { refName: 'refs/heads/feat/a', localBranchName: 'feat/a' },
        { refName: 'refs/heads/feat/b', localBranchName: 'feat/b' }
      ],
      { excludedBranchNames: new Set(['main', 'feat/a', 'feat/b']) }
    )

    expect(rows).toEqual([])
  })

  it('does not offer create-branch when the query exactly matches a busy local branch', () => {
    const rows = buildBranchRows(
      [{ refName: 'refs/heads/feat/busy', localBranchName: 'feat/busy' }],
      { excludedBranchNames: new Set(['feat/busy']), value: 'feat/busy' }
    )

    expect(rows).toEqual([])
  })

  it('offers create-branch when the query does not match any branch', () => {
    const rows = buildBranchRows(
      [{ refName: 'refs/heads/feat/busy', localBranchName: 'feat/busy' }],
      { excludedBranchNames: new Set(['feat/busy']), value: 'feat/brand-new' }
    )

    expect(rows).toEqual([
      { kind: 'create-branch', value: 'create-branch', name: 'feat/brand-new' }
    ])
  })

  it('fills up to resultLimit available branches when 30+ branches include many busy ones', () => {
    const busy = Array.from({ length: 25 }, (_, i) => `feat/busy-${i}`)
    const free = Array.from({ length: 15 }, (_, i) => `feat/free-${i}`)
    const branches: BaseRefSearchResult[] = [...busy, ...free].map((name) => ({
      refName: `refs/heads/${name}`,
      localBranchName: name
    }))

    const rows = buildBranchRows(branches, {
      excludedBranchNames: new Set(busy),
      resultLimit: 12
    })

    expect(rows).toHaveLength(13)
    expect(
      rows.every((row) => row.kind === 'branch' && row.localBranchName.startsWith('feat/free-'))
    ).toBe(true)
  })
})

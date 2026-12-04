import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { planSidebarRows } from '../sidebar-row-plan'
import { addHostSectionRows } from './host-section-rows'

// Guards #53012: under Group by Host a collapsed host's workspace rows were built, then dropped.
const HOSTS = ['local', 'ssh:devbox'] as const

function fleet(size: number) {
  const repos: Repo[] = HOSTS.map((hostId, index) => ({
    id: `repo-${index}`,
    path: `/work/repo-${index}`,
    displayName: `repo-${index}`,
    badgeColor: '#000000',
    addedAt: 0,
    ...(hostId === 'local' ? {} : { connectionId: 'devbox' })
  }))
  const worktrees: Worktree[] = Array.from({ length: size }, (_, index) => {
    const repoId = `repo-${index % HOSTS.length}`
    return {
      id: `${repoId}::/w/${index}`,
      repoId,
      path: `/w/${index}`,
      head: 'abc',
      branch: `refs/heads/b${index}`,
      isBare: false,
      isMainWorktree: false,
      displayName: `w${index}`,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: index % 5 === 0,
      sortOrder: 0,
      lastActivityAt: index
    }
  })
  return { repos, worktrees }
}

function renderHostSections(size: number, collapsedHostIds: readonly string[]) {
  const { repos, worktrees } = fleet(size)
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  const plan = planSidebarRows({
    groupBy: 'none',
    sortBy: 'recent',
    worktrees,
    repoMap,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((worktree) => [worktree.id, worktree])),
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: [],
    omitLaneHeaders: true
  })
  const collapsed = new Set(collapsedHostIds.map((hostId) => `host:${hostId}`))
  const rows = plan.render(collapsed)
  const sectionRows = addHostSectionRows({
    rows,
    hostOptions: [],
    workspaceHostScope: 'all',
    defaultHostId: 'local',
    localHostLabel: 'This Mac',
    collapsedHostKeys: collapsed,
    groupByHost: true,
    hostWorkspaceCounts: plan.hostWorkspaceCounts(collapsed)
  })
  return {
    builtItemRows: rows.filter((row) => row.type === 'item').length,
    sectionRowCount: sectionRows.length,
    headers: sectionRows.flatMap((row) =>
      row.type === 'host-header' ? [`${row.hostId}:${row.count}`] : []
    )
  }
}

describe('Group by Host collapse', () => {
  it.each([750, 7500])('builds no rows for collapsed hosts at %i workspaces', (size) => {
    const half = size / 2
    expect(renderHostSections(size, HOSTS)).toEqual({
      builtItemRows: 0,
      sectionRowCount: HOSTS.length,
      headers: [`local:${half}`, `ssh:devbox:${half}`]
    })
    expect(renderHostSections(size, ['ssh:devbox'])).toEqual({
      builtItemRows: half,
      sectionRowCount: half + HOSTS.length,
      headers: [`local:${half}`, `ssh:devbox:${half}`]
    })
  })

  it('produces no section rows when no workspaces survive filtering', () => {
    expect(renderHostSections(0, [])).toEqual({
      builtItemRows: 0,
      sectionRowCount: 0,
      headers: []
    })
  })
})

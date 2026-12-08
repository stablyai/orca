import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { planSidebarRows } from '../sidebar-row-plan'
import { addHostSectionRows } from './host-section-rows'

// Guards #53012: under Group by Host a collapsed host's workspace rows were built, then dropped.
const HOSTS = ['local', 'ssh:devbox'] as const

function renderHostSections(size: number, collapsedHostIds: readonly string[]) {
  const repos: Repo[] = HOSTS.map((hostId, index) => ({
    id: `repo-${index}`,
    path: `/work/repo-${index}`,
    displayName: `repo-${index}`,
    badgeColor: '#000',
    addedAt: 0,
    ...(hostId === 'local' ? {} : { connectionId: 'devbox' })
  }))
  const worktrees: Worktree[] = Array.from({ length: size }, (_, i) => ({
    id: `repo-${i % 2}::/w/${i}`,
    repoId: `repo-${i % 2}`,
    path: `/w/${i}`,
    head: 'abc',
    branch: `refs/heads/b${i}`,
    isBare: false,
    isMainWorktree: false,
    displayName: `w${i}`,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: i % 5 === 0,
    sortOrder: 0,
    lastActivityAt: i
  }))
  const plan = planSidebarRows({
    groupBy: 'none',
    sortBy: 'recent',
    worktrees,
    repoMap: new Map(repos.map((r) => [r.id, r])),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((w) => [w.id, w])),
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
  const collapsed = new Set(collapsedHostIds.map((id) => `host:${id}`))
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
    builtItemRows: rows.filter((r) => r.type === 'item').length,
    sectionRowCount: sectionRows.length,
    headers: sectionRows.flatMap((r) =>
      r.type === 'host-header' ? [`${r.hostId}:${r.count}`] : []
    )
  }
}

describe('Group by Host collapse', () => {
  it.each([750, 7500])('builds no rows for collapsed hosts at %i workspaces', (size) => {
    const half = size / 2
    expect(renderHostSections(size, HOSTS)).toEqual({
      builtItemRows: 0,
      sectionRowCount: 2,
      headers: [`local:${half}`, `ssh:devbox:${half}`]
    })
    expect(renderHostSections(size, ['ssh:devbox'])).toEqual({
      builtItemRows: half,
      sectionRowCount: half + 2,
      headers: [`local:${half}`, `ssh:devbox:${half}`]
    })
  })

  it('produces no section rows when empty', () => {
    expect(renderHostSections(0, [])).toEqual({ builtItemRows: 0, sectionRowCount: 0, headers: [] })
  })
})

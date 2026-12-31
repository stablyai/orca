import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, toSshExecutionHostId } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { indexHiddenProjects } from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { NO_WORKSPACE_ROW_FILTERS } from '../../workspace-view/workspace-row-filters'
import type { Worktree } from '../../worktree/types'
import { planSidebarFeedRows, type SidebarFeedView } from '../feed/plan-sidebar-feed-rows'
import type { SidebarFeedDomains } from '../feed/sidebar-feed-domains'
import type { SidebarFeedIndex } from '../feed/sidebar-feed-index'
import { planSidebarRows } from '../sidebar-row-plan'
import { resolveFolderFilterRepoIdsForReveal } from './folder-workspace-project-filter'

const SSH_HOST = toSshExecutionHostId('ssh-box')

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/repos/${id}`,
  displayName: id,
  badgeColor: '#6b7280',
  kind: 'git',
  addedAt: 1,
  ...extra
})

const group = (id: string, name: string, extra: Partial<ProjectGroup> = {}): ProjectGroup => ({
  id,
  name,
  parentPath: `/groups/${id}`,
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1,
  ...extra
})

const folder = (
  id: string,
  projectGroupId: string,
  extra: Partial<FolderWorkspace> = {}
): FolderWorkspace => ({
  id,
  projectGroupId,
  name: id,
  folderPath: `/folders/${id}`,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  ...extra
})

const worktree = (id: string, repoId: string, extra: Partial<Worktree> = {}): Worktree => ({
  id,
  repoId,
  instanceId: `${id}-inst`,
  path: `/wt/${id}`,
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: id,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  hostId: LOCAL_EXECUTION_HOST_ID,
  ...extra
})

const EMPTY_DOMAINS: SidebarFeedDomains = {
  workspaces: new Map(),
  activity: new Map(),
  review: new Map(),
  creations: new Map(),
  pairedServerHosts: new Map(),
  pairedServerRows: new Map(),
  repoIcons: new Map(),
  desktop: null,
  projectCatalog: null,
  retention: null
}

function makeFeedView(overrides: Partial<SidebarFeedView> = {}): SidebarFeedView {
  return {
    groupBy: 'repo',
    sortBy: 'name',
    projectOrderBy: 'manual',
    collapsedGroups: new Set(),
    filters: NO_WORKSPACE_ROW_FILTERS,
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: null,
    workspaceStatuses: [],
    pinnedDisplayPolicy: 'single-location',
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    hostLabelOverrides: new Map(),
    localHostLabel: 'Local',
    ...overrides
  }
}

function runFeedPlan(args: {
  repos: Repo[]
  projectGroups: ProjectGroup[]
  worktrees: Worktree[]
  folderWorkspaces: FolderWorkspace[]
  filterRepoIds: string[]
  groupBy?: SidebarFeedView['groupBy']
  visibleWorkspaceHostIds?: SidebarFeedView['visibleWorkspaceHostIds']
  projectWindowScope?: Parameters<typeof planSidebarFeedRows>[5] extends infer E
    ? E extends { projectWindowScope?: infer S }
      ? S
      : never
    : never
}) {
  const repoMap = new Map(args.repos.map((entry) => [entry.id, entry]))
  const index: SidebarFeedIndex = {
    workspaces: [],
    worktrees: args.worktrees,
    folderWorkspaces: args.folderWorkspaces,
    repoMap,
    repoOf: (row) => repoMap.get(row.repoId),
    lineageParentIdentities: undefined
  }
  const planned = planSidebarFeedRows(
    EMPTY_DOMAINS,
    index,
    {
      repos: args.repos,
      projectGroups: args.projectGroups,
      projectGrouping: { projects: [], projectHostSetups: [] }
    },
    makeFeedView({
      groupBy: args.groupBy ?? 'repo',
      visibleWorkspaceHostIds: args.visibleWorkspaceHostIds ?? null,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: args.filterRepoIds }
    }),
    [],
    args.projectWindowScope ? { projectWindowScope: args.projectWindowScope } : {}
  )
  const rows = planned.plan.render(new Set())
  return {
    planned,
    folderIds: rows
      .filter((row) => row.type === 'folder-workspace')
      .map((row) => row.folderWorkspace.id)
      .sort(),
    groupHeaderIds: rows
      .flatMap((row) => (row.type === 'header' && row.projectGroup ? [row.projectGroup.id] : []))
      .sort()
  }
}

describe('folder workspace project filtering', () => {
  it('hides unrelated normal and pinned folder workspaces when selecting one repo and restores them on clear', () => {
    const repos = [repo('repo-a'), repo('repo-b')]
    const groups = [group('pg-1', 'One'), group('pg-2', 'Two')]
    const folders = [folder('fw-1', 'pg-1'), folder('fw-2', 'pg-2', { isPinned: true })]
    const worktrees = [worktree('wt-a', 'repo-a'), worktree('wt-b', 'repo-b')]

    for (const groupBy of ['repo', 'none'] as const) {
      const filtered = runFeedPlan({
        repos,
        projectGroups: groups,
        worktrees,
        folderWorkspaces: folders,
        filterRepoIds: ['repo-a'],
        groupBy
      })
      expect(filtered.planned.visibleFolderWorkspaces).toEqual([])
      expect(filtered.folderIds).toEqual([])
      expect(filtered.groupHeaderIds).toEqual([])

      const cleared = runFeedPlan({
        repos,
        projectGroups: groups,
        worktrees,
        folderWorkspaces: folders,
        filterRepoIds: [],
        groupBy
      })
      expect(cleared.folderIds).toEqual(['fw-1', 'fw-2'])
      expect(cleared.groupHeaderIds).toEqual(groupBy === 'repo' ? ['pg-1', 'pg-2'] : [])
    }
  })

  it('keeps folders in the selected repo group and its ancestors while hiding sibling, descendant, and unrelated groups', () => {
    const groups = [
      group('root', 'Root'),
      group('child', 'Child', { parentGroupId: 'root' }),
      group('grandchild', 'Grandchild', { parentGroupId: 'child' }),
      group('sibling', 'Sibling', { parentGroupId: 'root' }),
      group('other', 'Other')
    ]
    const repos = [
      repo('repo-child', { projectGroupId: 'child' }),
      repo('repo-grandchild', { projectGroupId: 'grandchild' }),
      repo('repo-other', { projectGroupId: 'other' })
    ]
    const folders = [
      folder('fw-root', 'root'),
      folder('fw-child', 'child'),
      folder('fw-grandchild', 'grandchild'),
      folder('fw-sibling', 'sibling'),
      folder('fw-other', 'other')
    ]

    const result = runFeedPlan({
      repos,
      projectGroups: groups,
      worktrees: [worktree('wt-child', 'repo-child')],
      folderWorkspaces: folders,
      filterRepoIds: ['repo-child']
    })

    expect(result.folderIds).toEqual(['fw-child', 'fw-root'])
    expect(result.groupHeaderIds).toEqual(['child', 'root'])
  })

  it('treats hidden-only selections as inactive, unknown selections as empty, and tab scope as exempt', () => {
    const repos = [repo('repo-a'), repo('repo-hidden', { hiddenAt: 10 })]
    const groups = [group('pg-1', 'One')]
    const folders = [folder('fw-1', 'pg-1')]
    const worktrees = [worktree('wt-a', 'repo-a')]

    expect(
      runFeedPlan({
        repos,
        projectGroups: groups,
        worktrees,
        folderWorkspaces: folders,
        filterRepoIds: ['repo-hidden']
      }).folderIds
    ).toEqual(['fw-1'])

    expect(
      runFeedPlan({
        repos,
        projectGroups: groups,
        worktrees,
        folderWorkspaces: folders,
        filterRepoIds: ['missing-repo']
      }).folderIds
    ).toEqual([])

    expect(
      runFeedPlan({
        repos,
        projectGroups: groups,
        worktrees,
        folderWorkspaces: folders,
        filterRepoIds: ['repo-a'],
        projectWindowScope: {
          kind: 'tab',
          windowKey: 'win-tab',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: folderWorkspaceKey('fw-1'),
          repoId: null,
          snapshot: { claims: [], ownerByWorkspace: {} }
        }
      }).folderIds
    ).toEqual(['fw-1'])
  })

  it('filters folder workspaces inside direct planSidebarRows calls', () => {
    const repos = [repo('repo-a'), repo('repo-b', { projectGroupId: 'pg-b' })]
    const groups = [group('pg-a', 'A'), group('pg-b', 'B')]
    const folders = [folder('fw-a', 'pg-a'), folder('fw-b', 'pg-b')]
    const wtA = worktree('wt-a', 'repo-a')

    const rows = planSidebarRows({
      groupBy: 'repo',
      sortBy: 'name',
      worktrees: [wtA],
      repoMap: new Map(repos.map((entry) => [entry.id, entry])),
      repos,
      prGroupOf: () => 'in-progress',
      workspaceStatuses: [],
      projectOrderBy: 'manual',
      lineageById: {},
      worktreeMap: new Map([[wtA.id, wtA]]),
      nestLineage: true,
      projectGroups: groups,
      placeholderRepoIds: new Set(),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [],
      folderWorkspaces: folders,
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      pinnedDisplayPolicy: 'single-location',
      filterRepoIds: ['repo-a']
    }).render(new Set())

    expect(rows.filter((row) => row.type === 'folder-workspace')).toEqual([])
  })

  it('computes reveal filter updates for repo-backed, ancestor, folder-only, and visible folders', () => {
    const groups = [
      group('root', 'Root'),
      group('sub', 'Sub', { parentGroupId: 'root' }),
      group('folder-only', 'Folder only')
    ]
    const repos = [
      repo('repo-other'),
      repo('repo-local', { projectGroupId: 'sub' }),
      repo('repo-ssh', { projectGroupId: 'sub', executionHostId: SSH_HOST })
    ]
    const hiddenProjects = indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID)

    expect(
      resolveFolderFilterRepoIdsForReveal({
        projectGroupId: 'root',
        filterRepoIds: ['repo-other'],
        repos,
        projectGroups: groups,
        hiddenProjects,
        targetHostId: SSH_HOST
      })
    ).toEqual(['repo-other', 'repo-ssh'])

    expect(
      resolveFolderFilterRepoIdsForReveal({
        projectGroupId: 'folder-only',
        filterRepoIds: ['repo-other'],
        repos,
        projectGroups: groups,
        hiddenProjects
      })
    ).toEqual([])

    expect(
      resolveFolderFilterRepoIdsForReveal({
        projectGroupId: 'root',
        filterRepoIds: ['repo-local'],
        repos,
        projectGroups: groups,
        hiddenProjects
      })
    ).toBeNull()
  })

  it('retains a local ancestor folder when the selected repo sits in a filtered-out SSH child group', () => {
    const groups = [
      group('outer', 'Outer'),
      group('child-ssh', 'Child SSH', { parentGroupId: 'outer', executionHostId: SSH_HOST })
    ]
    const repos = [
      repo('repo-local'),
      repo('repo-ssh', { projectGroupId: 'child-ssh', executionHostId: SSH_HOST })
    ]
    const folders = [folder('fw-local', 'outer')]

    const result = runFeedPlan({
      repos,
      projectGroups: groups,
      worktrees: [worktree('wt-ssh', 'repo-ssh', { hostId: SSH_HOST })],
      folderWorkspaces: folders,
      filterRepoIds: ['repo-ssh'],
      visibleWorkspaceHostIds: [LOCAL_EXECUTION_HOST_ID]
    })

    expect(result.planned.visibleFolderWorkspaces.map((entry) => entry.id)).toEqual(['fw-local'])
    expect(result.folderIds).toEqual(['fw-local'])
  })

  it('uses last-copy parent edges for duplicate same-ID groups during reveal', () => {
    const groups = [
      group('root', 'Root'),
      group('other', 'Other'),
      group('sub', 'Sub', { parentGroupId: 'root' }),
      group('sub', 'Sub', { parentGroupId: 'other', executionHostId: SSH_HOST })
    ]
    const repos = [repo('repo-unrelated'), repo('repo-sub', { projectGroupId: 'sub' })]
    const hiddenProjects = indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID)

    expect(
      resolveFolderFilterRepoIdsForReveal({
        projectGroupId: 'root',
        filterRepoIds: ['repo-unrelated'],
        repos,
        projectGroups: groups,
        hiddenProjects
      })
    ).toEqual([])
  })
})

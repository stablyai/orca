import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { renderSidebarFeedRows } from '../feed/sidebar-feed-rows'
import { planSidebarRows } from '../sidebar-row-plan'
import { resolveSidebarHostSectionLayout } from './host-section-layout'
import { ALL_GROUP_KEY } from '../sections/group-keys'

const hostOptions = [
  { id: 'local', kind: 'local', label: 'local', detail: '', health: 'local' },
  { id: 'ssh:box', kind: 'ssh', label: 'box', detail: '', health: 'available' }
] as const

const view = {
  workspaceHostScope: 'all',
  visibleWorkspaceHostIds: null,
  defaultHostId: 'local',
  localHostLabel: 'local'
} as const

describe('resolveSidebarHostSectionLayout', () => {
  it('keeps the default all-hosts view project-first even with several hosts registered', () => {
    expect(
      resolveSidebarHostSectionLayout({
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: null,
        hostOptions
      })
    ).toEqual({ mode: 'project', hostScoped: false, sectionsMayDraw: false })
  })

  it('sections by host only when an explicit host filter has several hosts visible', () => {
    expect(
      resolveSidebarHostSectionLayout({
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: ['local', 'ssh:box'],
        hostOptions
      })
    ).toEqual({ mode: 'host', hostScoped: true, sectionsMayDraw: true })
    expect(
      resolveSidebarHostSectionLayout({
        workspaceHostScope: 'ssh:box',
        visibleWorkspaceHostIds: null,
        hostOptions
      })
    ).toEqual({ mode: 'host', hostScoped: true, sectionsMayDraw: false })
  })

  it('keeps project-window lists project-first regardless of the window filter state', () => {
    expect(
      resolveSidebarHostSectionLayout({
        workspaceHostScope: 'ssh:box',
        visibleWorkspaceHostIds: null,
        hostOptions,
        projectWindowScoped: true
      })
    ).toEqual({ mode: 'project', hostScoped: false, sectionsMayDraw: false })
  })
})

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

const worktree = (id: string, repoId: string, extra: Partial<Worktree> = {}): Worktree => ({
  id,
  repoId,
  path: `/w/${id}`,
  branch: `refs/heads/${id}`,
  head: 'h',
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  ...extra
})

describe('same project registered on two hosts', () => {
  const localRepo = repo('a')
  const remoteRepo = repo('a', { connectionId: 'box' })
  const repos = [localRepo, remoteRepo]
  const worktrees = [worktree('a1', 'a'), worktree('a2', 'a', { hostId: 'ssh:box' })]
  const plan = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees,
    repoMap: new Map([['a', localRepo]]),
    repos,
    repoOfWorktree: (worktree) => (worktree.hostId === 'ssh:box' ? remoteRepo : localRepo),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
    nestLineage: false,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  })

  it('draws one project header and no host headers in the default view', () => {
    const { sectionRows } = renderSidebarFeedRows(
      {
        plan,
        orderedHostOptions: [...hostOptions],
        hostLayout: resolveSidebarHostSectionLayout({
          workspaceHostScope: view.workspaceHostScope,
          visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
          hostOptions
        })
      },
      view,
      new Set()
    )
    expect(sectionRows.filter((row) => row.type === 'host-header')).toEqual([])
    expect(
      sectionRows.filter((row) => row.type === 'header' && row.icon.kind === 'project')
    ).toHaveLength(1)
    expect(sectionRows.filter((row) => row.type === 'item')).toHaveLength(2)
    const node = plan.projectNodes.get('repo:a')
    expect(node?.label).toBe('a')
    expect([...(node?.hostPlacements.keys() ?? [])]).toEqual(['local', 'ssh:box'])
    expect(node?.hostPlacements.get('ssh:box')?.repo).toBe(remoteRepo)
    const header = sectionRows.find((row) => row.type === 'header' && row.icon.kind === 'project')
    expect(header && header.type === 'header' ? header.hostRepos?.size : undefined).toBe(2)
  })

  it('still sections by host when the user explicitly filters both hosts', () => {
    const explicitView = { ...view, visibleWorkspaceHostIds: ['local', 'ssh:box'] } as const
    const { sectionRows } = renderSidebarFeedRows(
      {
        plan,
        orderedHostOptions: [...hostOptions],
        hostLayout: resolveSidebarHostSectionLayout({
          workspaceHostScope: explicitView.workspaceHostScope,
          visibleWorkspaceHostIds: explicitView.visibleWorkspaceHostIds,
          hostOptions
        })
      },
      explicitView,
      new Set()
    )
    expect(sectionRows.filter((row) => row.type === 'host-header')).toHaveLength(2)
    expect(sectionRows.filter((row) => row.type === 'item')).toHaveLength(2)
  })
})

describe('default all-hosts view with one content host', () => {
  const localRepo = repo('a')
  const remoteRepo = repo('a', { connectionId: 'box' })
  const worktrees = [worktree('a2', 'a', { hostId: 'ssh:box' })]
  const plan = planSidebarRows({
    groupBy: 'none',
    sortBy: 'manual',
    worktrees,
    repoMap: new Map([['a', localRepo]]),
    repos: [localRepo, remoteRepo],
    repoOfWorktree: () => remoteRepo,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
    nestLineage: false,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  })
  const planned = {
    plan,
    orderedHostOptions: [...hostOptions],
    hostLayout: resolveSidebarHostSectionLayout({
      workspaceHostScope: view.workspaceHostScope,
      visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
      hostOptions
    })
  }

  it('keeps project-view collapse keys and rows unscoped with one content host', () => {
    expect(planned.hostLayout).toEqual({
      mode: 'project',
      hostScoped: false,
      sectionsMayDraw: false
    })
    const expanded = renderSidebarFeedRows(planned, view, new Set())
    expect(expanded.sectionRows.some((row) => row.type === 'host-header')).toBe(false)
    expect(expanded.sectionRows.filter((row) => row.type === 'item')).toHaveLength(1)
    const allHeader = expanded.sectionRows.find(
      (row) => row.type === 'header' && row.key === ALL_GROUP_KEY
    )
    expect(
      allHeader && allHeader.type === 'header' ? allHeader.collapseKey : 'missing'
    ).toBeUndefined()

    const collapsed = renderSidebarFeedRows(planned, view, new Set([ALL_GROUP_KEY]))
    expect(
      collapsed.sectionRows.some((row) => row.type === 'header' && row.key === ALL_GROUP_KEY)
    ).toBe(true)
    expect(collapsed.sectionRows.filter((row) => row.type === 'item')).toHaveLength(0)

    const hostScopedCollapsed = renderSidebarFeedRows(
      planned,
      view,
      new Set([`${ALL_GROUP_KEY}:host:ssh:box`])
    )
    expect(hostScopedCollapsed.sectionRows.filter((row) => row.type === 'item')).toHaveLength(1)
  })
})

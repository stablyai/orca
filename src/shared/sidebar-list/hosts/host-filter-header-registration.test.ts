import { describe, expect, it } from 'vitest'
import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { createHostScopedRepoOf } from '../feed/sidebar-feed-index'
import { planSidebarRows } from '../sidebar-row-plan'
import { addHostSectionRows } from './host-section-rows'

// Header actions (Remove project) act on header.repo: a host filter must never leave it on a hidden host.
const repo = (id: string, connectionId?: string): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  connectionId
})

const workspace = (id: string, repoId: string, hostId: ExecutionHostId): Worktree => ({
  id: `${repoId}::/w/${id}`,
  repoId,
  hostId,
  path: `/w/${id}`,
  head: 'abc',
  branch: `refs/heads/${id}`,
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
  lastActivityAt: 0
})

function headerHosts(collapsedGroups: Set<string>): ExecutionHostId[] {
  const headers = shownHeaders(collapsedGroups)
  return headers.flatMap((row) =>
    row.type === 'header' && row.repo ? [getRepoExecutionHostIdOrDefault(row.repo, 'local')] : []
  )
}

function shownHeaders(collapsedGroups: Set<string>) {
  const repos = [repo('app'), repo('notes', 'devbox'), repo('app', 'build-server')]
  const repoMap = new Map(repos.map((entry) => [entry.id, entry]))
  const worktrees = [workspace('a1', 'app', 'local'), workspace('n1', 'notes', 'ssh:devbox')]
  const rows = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'name',
    worktrees,
    repoMap,
    repoOfWorktree: createHostScopedRepoOf(repos, repoMap),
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
    // A pending creation on the filtered-out build-server must not give its header that host's registration.
    pendingCreations: [{ creationId: 'c1', repoId: 'app' }],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  }).render(collapsedGroups)
  return addHostSectionRows({
    rows,
    hostOptions: [],
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: ['local', 'ssh:devbox'],
    defaultHostId: 'local',
    localHostLabel: 'This Mac',
    groupByHost: false
  })
}

describe('project headers under a several-host filter', () => {
  it.each([
    ['expanded', new Set<string>()],
    ['collapsed', new Set(['repo:app'])]
  ])('act only on shown hosts when %s', (_label, collapsedGroups) => {
    expect(headerHosts(collapsedGroups).sort()).toEqual(['local', 'ssh:devbox'])
    const hostRepoHosts = shownHeaders(collapsedGroups).flatMap((row) =>
      row.type === 'header' ? [...(row.hostRepos?.keys() ?? [])] : []
    )
    expect(hostRepoHosts).not.toContain('ssh:build-server')
  })
})

describe('an empty project whose only per-host registration is on a filtered-out host', () => {
  it.each([
    ['expanded', new Set<string>()],
    ['collapsed', new Set(['project:p'])]
  ])('hides nothing on that host when %s', (_label, collapsedGroups) => {
    const repos = [repo('app-local'), repo('app-remote', 'build-server')]
    const repoMap = new Map(repos.map((entry) => [entry.id, entry]))
    const rows = planSidebarRows({
      groupBy: 'repo',
      sortBy: 'name',
      worktrees: [],
      repoMap,
      repoOfWorktree: createHostScopedRepoOf(repos, repoMap),
      prGroupOf: () => 'in-progress',
      workspaceStatuses: [],
      projectOrderBy: 'manual',
      lineageById: {},
      worktreeMap: new Map(),
      nestLineage: true,
      projectGroups: [],
      placeholderRepoIds: new Set(['app-local']),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [{ creationId: 'c1', repoId: 'app-remote' }],
      folderWorkspaces: [],
      defaultHostId: 'local',
      pinnedDisplayPolicy: 'single-location',
      filterRepoIds: [],
      projectGrouping: {
        projects: [{ id: 'p', displayName: 'app' }],
        projectHostSetups: repos.map((entry, i) => ({
          id: `s${i}`,
          projectId: 'p',
          hostId: i ? 'ssh:build-server' : 'local',
          repoId: entry.id,
          path: entry.path,
          displayName: entry.displayName,
          setupMethod: 'imported-existing-folder' as const
        }))
      }
    }).render(collapsedGroups)
    const header = addHostSectionRows({
      rows,
      hostOptions: [],
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: ['local', 'ssh:devbox'],
      defaultHostId: 'local',
      localHostLabel: 'This Mac',
      groupByHost: false
    }).find((row) => row.type === 'header' && row.key === 'project:p')
    if (header?.type !== 'header' || !header.repo) {
      throw new Error('expected the project header')
    }
    // Hide from Sidebar acts on hostRepos when set, otherwise on header.repo.
    const hideTargets = header.hostRepos ? [...header.hostRepos.values()] : [header.repo]
    expect(hideTargets.map((entry) => getRepoExecutionHostIdOrDefault(entry, 'local'))).toEqual([
      'local'
    ])
  })
})

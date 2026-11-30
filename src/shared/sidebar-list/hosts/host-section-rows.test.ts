import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { cloneDefaultWorkspaceStatuses } from '../../workspace/status/workspace-statuses'
import { planSidebarRows } from '../sidebar-row-plan'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { renderSidebarFeedRows } from '../feed/sidebar-feed-rows'
import type { HostSectionOption, HostSectionRow } from './host-section-rows'

const repo = (id: string, overrides: Partial<Repo> = {}): Repo => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1,
  ...overrides
})

const worktree = (owner: Repo): Worktree => ({
  ...(owner.connectionId ? { hostId: `ssh:${owner.connectionId}` } : {}),
  id: `${owner.id}::/w/${owner.id}1`,
  repoId: owner.id,
  path: `/w/${owner.id}1`,
  displayName: `${owner.id}1`,
  branch: `refs/heads/${owner.id}1`,
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
})

const group = (id: string, overrides: Partial<ProjectGroup> = {}): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

const folder: FolderWorkspace = {
  id: 'f',
  projectGroupId: 'inner',
  name: 'f',
  folderPath: '/folders/f',
  connectionId: null,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 1,
  updatedAt: 1
}

const host = (id: ExecutionHostId): HostSectionOption => ({
  id,
  kind: id === 'local' ? 'local' : 'ssh',
  label: id,
  detail: '',
  health: id === 'local' ? 'local' : 'available'
})

const describeRow = (row: HostSectionRow): string => {
  switch (row.type) {
    case 'host-header':
      return `${row.key}#${row.count}`
    case 'header':
      return row.key
    case 'item':
      return row.worktree.displayName
    case 'folder-workspace':
      return row.folderWorkspace.name
    default:
      return row.type
  }
}

// Group "outer" holds ssh project b and group "inner": local project e, ssh project d, empty
// project z, folder f and empty group "hollow", plus the empty group "void". d1 is a lineage child of e1, so it sits in
// the local section with e1. Empty groups ("void", root "spare") have no rows, so no host section.
const repos = [
  repo('a'),
  repo('b', { connectionId: 'box', projectGroupId: 'outer' }),
  repo('c', { connectionId: 'box' }),
  repo('e', { projectGroupId: 'inner' }),
  repo('d', { connectionId: 'box', projectGroupId: 'inner' }),
  repo('z', { projectGroupId: 'inner' })
]
const worktrees = repos.filter((owner) => owner.id !== 'z').map(worktree)
const [e1, d1] = [worktrees[3], worktrees[4]]
const plan = planSidebarRows({
  groupBy: 'repo',
  sortBy: 'smart',
  worktrees,
  repoMap: new Map(repos.map((owner) => [owner.id, owner])),
  prGroupOf: () => 'in-progress',
  repoOrder: new Map(repos.map((owner, index) => [owner.id, index])),
  workspaceStatuses: cloneDefaultWorkspaceStatuses(),
  projectOrderBy: 'manual',
  lineageById: {},
  lineageParentIdentities: new Map([[getWorktreeHostIdentity(d1), getWorktreeHostIdentity(e1)]]),
  worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
  nestLineage: true,
  projectGroups: [
    group('spare'),
    group('outer', { tabOrder: 1 }),
    group('inner', { parentGroupId: 'outer' }),
    group('void', { parentGroupId: 'outer', tabOrder: 1 }),
    group('hollow', { parentGroupId: 'inner' })
  ],
  placeholderRepoIds: new Set(['z']),
  importedWorktreesByRepo: new Map(),
  newExternalWorktreesInboxByRepo: new Map(),
  pendingCreations: [],
  folderWorkspaces: [folder],
  defaultHostId: 'local',
  pinnedDisplayPolicy: 'single-location',
  filterRepoIds: []
})

const sectionRows = (collapsedGroups: string[]): string[] =>
  renderSidebarFeedRows(
    { plan, orderedHostOptions: [host('local'), host('ssh:box')], hostScoped: true },
    {
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: ['local', 'ssh:box'],
      defaultHostId: 'local',
      localHostLabel: 'local'
    },
    new Set(collapsedGroups)
  ).sectionRows.map(describeRow)

const expanded = [
  'project-group:spare',
  'project-group:hollow',
  'project-group:void',
  'host:local#4',
  'project-group:outer',
  'project-group:inner',
  'f',
  'repo:e',
  'e1',
  'd1',
  'repo:z',
  'repo:a',
  'a1',
  'host:ssh:box#2',
  'project-group:outer',
  'repo:b',
  'b1',
  'repo:c',
  'c1'
]

it('keeps a collapsed project group in each host section it spans, where it sits expanded', () => {
  expect(sectionRows([])).toEqual(expanded)
  // Collapsing hides only the group's own contents, empty child groups included; host badges
  // still count its workspaces where they sit.
  expect(sectionRows(['project-group:outer'])).toEqual([
    'project-group:spare',
    'host:local#4',
    'project-group:outer',
    'repo:a',
    'a1',
    'host:ssh:box#2',
    'project-group:outer',
    'repo:c',
    'c1'
  ])
  expect(sectionRows(['project-group:inner'])).toEqual([
    'project-group:spare',
    'project-group:void',
    'host:local#4',
    'project-group:outer',
    'project-group:inner',
    'repo:a',
    'a1',
    'host:ssh:box#2',
    'project-group:outer',
    'repo:b',
    'b1',
    'repo:c',
    'c1'
  ])
  expect(sectionRows(['project-group:spare'])).toEqual(expanded)
  // A collapsed host section drops the parents' headers; their empty descendants stay hidden.
  expect(sectionRows(['project-group:outer', 'host:local', 'host:ssh:box'])).toEqual([
    'project-group:spare',
    'host:local#4',
    'host:ssh:box#2'
  ])
  expect(sectionRows(['project-group:outer', 'host:local'])).toEqual([
    'project-group:spare',
    'host:local#4',
    'host:ssh:box#2',
    'project-group:outer',
    'repo:c',
    'c1'
  ])
})

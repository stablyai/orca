import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { createHostScopedRepoOf } from '../feed/sidebar-feed-index'
import { renderSidebarFeedRows } from '../feed/sidebar-feed-rows'
import { planSidebarRows } from '../sidebar-row-plan'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})
const worktree = (
  id: string,
  repoId: string,
  isPinned = false,
  hostId?: ExecutionHostId
): Worktree => ({
  ...(hostId ? { hostId } : {}),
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
  isPinned,
  sortOrder: 0,
  lastActivityAt: 0
})
const group = (id: string, extra: Partial<ProjectGroup> = {}): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0,
  ...extra
})
const SSH = { connectionId: 'box' }

/** The rendered rows with both hosts in the filter. */
function hostSectionRows(
  repos: Repo[],
  worktrees: Worktree[],
  projectGroups: ProjectGroup[],
  collapsedGroups: ReadonlySet<string> = new Set(),
  visibleWorkspaceHostIds: ExecutionHostId[] = ['local', 'ssh:box']
) {
  const repoMap = new Map(repos.map((entry) => [entry.id, entry]))
  const plan = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees,
    repoMap,
    repos,
    repoOfWorktree: createHostScopedRepoOf(repos, repoMap),
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
    nestLineage: false,
    projectGroups,
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  })
  const { sectionRows } = renderSidebarFeedRows(
    {
      plan,
      hostScoped: true,
      orderedHostOptions: [
        { id: 'local', kind: 'local', label: 'local', detail: '', health: 'local' },
        { id: 'ssh:box', kind: 'ssh', label: 'box', detail: '', health: 'available' }
      ]
    },
    {
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds,
      defaultHostId: 'local',
      localHostLabel: 'local'
    },
    collapsedGroups
  )
  return sectionRows
}

/** The host section each project group header is drawn in, with both hosts in the filter. */
function groupPlacement(repos: Repo[], worktrees: Worktree[], projectGroups: ProjectGroup[]) {
  const placement: Record<string, string[]> = {}
  let section = 'above host sections'
  for (const row of hostSectionRows(repos, worktrees, projectGroups)) {
    if (row.type === 'host-header') {
      section = row.hostId
    } else if (row.type === 'header' && row.projectGroup && !row.repo) {
      ;(placement[section] ??= []).push(row.projectGroup.name)
    }
  }
  return placement
}

// A group whose only workspaces are pinned has no rows of its own (#53176).
describe('project groups without rows in host sections', () => {
  const ungrouped = [repo('a'), repo('b', SSH)]
  const ungroupedRows = [worktree('a1', 'a'), worktree('b1', 'b')]

  it('draws the group where its projects are, not above every section', () => {
    expect(
      groupPlacement(
        [...ungrouped, repo('p', { ...SSH, projectGroupId: 'G' })],
        [...ungroupedRows, worktree('p1', 'p', true)],
        // Direct SSH creates groups locally, without a connection id.
        [group('G')]
      )
    ).toEqual({ 'ssh:box': ['G'] })
  })

  it('gives an ancestor drawn above a child on another host its own copy too', () => {
    expect(
      groupPlacement(
        [repo('q', { projectGroupId: 'O' }), repo('p', { ...SSH, projectGroupId: 'G' })],
        [worktree('q1', 'q', true), worktree('p1', 'p', true)],
        [
          group('O'),
          group('G', { ...SSH, parentGroupId: 'O' }),
          group('H', { ...SSH, parentGroupId: 'O', tabOrder: 1 })
        ]
      )
    ).toEqual({ local: ['O'], 'ssh:box': ['O', 'G', 'H'] })
  })

  it('draws each ancestor once per host section when sibling children are empty', () => {
    expect(
      groupPlacement(
        [
          ...ungrouped,
          repo('g', { ...SSH, projectGroupId: 'G' }),
          repo('h', { ...SSH, projectGroupId: 'H' })
        ],
        [...ungroupedRows, worktree('g1', 'g', true), worktree('h1', 'h', true)],
        [
          group('O', SSH),
          group('M', { ...SSH, parentGroupId: 'O' }),
          group('G', { ...SSH, parentGroupId: 'M' }),
          group('H', { ...SSH, parentGroupId: 'M', tabOrder: 1 })
        ]
      )
    ).toEqual({ 'ssh:box': ['O', 'M', 'G', 'H'] })
  })

  it('keeps the primary copy of an ancestor where its projects are', () => {
    const rows = hostSectionRows(
      [repo('a'), repo('x', { ...SSH, projectGroupId: 'X' }), repo('l', { projectGroupId: 'G' })],
      [worktree('a1', 'a'), worktree('x1', 'x'), worktree('l1', 'l', true)],
      [group('X', SSH), group('G', { parentGroupId: 'X' })]
    )
    const copiesOfX = rows.flatMap((row) =>
      row.type === 'header' && row.projectGroup?.id === 'X'
        ? [{ hostId: row.hostId, repeated: row.repeated ?? false }]
        : []
    )
    expect(copiesOfX).toEqual([
      { hostId: 'local', repeated: true },
      { hostId: 'ssh:box', repeated: false }
    ])
  })

  it('keeps a group with no projects on its own host', () => {
    expect(groupPlacement(ungrouped, ungroupedRows, [group('E', SSH)])).toEqual({
      'ssh:box': ['E']
    })
  })

  it('keeps the list flat when only one host has workspaces', () => {
    expect(groupPlacement([repo('a')], [worktree('a1', 'a')], [group('E', SSH)])).toEqual({
      'above host sections': ['E']
    })
    expect(groupPlacement([repo('b', SSH)], [worktree('b1', 'b')], [group('E')])).toEqual({
      'above host sections': ['E']
    })
  })
})

/** `key` is a header copy's fold key; workspaces have none. */
type DrawnRow = { host: string; kind: 'group' | 'project' | 'item'; id: string; key: string }

/** Every drawn group header, project header and workspace, with its host section and fold key. */
function drawnRows(rows: ReturnType<typeof hostSectionRows>): DrawnRow[] {
  const drawn: DrawnRow[] = []
  let host = 'above host sections'
  for (const row of rows) {
    if (row.type === 'host-header') {
      host = row.hostId
    } else if (row.type === 'header' && (row.repo || row.projectGroup?.id)) {
      const kind = row.repo ? 'project' : 'group'
      const id = row.repo?.id ?? row.projectGroup?.id ?? ''
      drawn.push({ host, kind, id, key: row.collapseKey ?? row.key })
    } else if (row.type === 'item') {
      drawn.push({ host, kind: 'item', id: row.worktree.id, key: '' })
    }
  }
  return drawn
}

function itemsByHost(rows: readonly DrawnRow[]): Record<string, string[]> {
  const items: Record<string, string[]> = {}
  for (const row of rows) {
    if (row.kind === 'item') {
      ;(items[row.host] ??= []).push(row.id)
    }
  }
  return items
}

// Folding one host's copy of a project or project group leaves the other host's copy open, and
// that copy keeps its key and fold when a host filter shows it alone (#71952).
describe('a fold applies only to its own host copy', () => {
  const nested = {
    header: { kind: 'group', id: 'O' },
    repos: [repo('l', { projectGroupId: 'G' }), repo('r', { ...SSH, projectGroupId: 'G' })],
    worktrees: [worktree('l1', 'l'), worktree('r1', 'r')],
    groups: [group('O'), group('G', { parentGroupId: 'O' })]
  }
  const fixtures = {
    'project group': { ...nested, header: { kind: 'group', id: 'G' }, groups: [group('G')] },
    'nested project group': nested,
    project: {
      header: { kind: 'project', id: 'p' },
      repos: [repo('p'), repo('p', SSH)],
      worktrees: [worktree('l1', 'p', false, 'local'), worktree('r1', 'p', false, 'ssh:box')],
      groups: []
    }
  }

  it.each(Object.entries(fixtures))('%s', (_name, fixture) => {
    const render = (collapsed: string[], hosts?: ExecutionHostId[]) =>
      drawnRows(
        hostSectionRows(fixture.repos, fixture.worktrees, fixture.groups, new Set(collapsed), hosts)
      )
    const copies = (rows: readonly DrawnRow[]) =>
      rows.filter((row) => row.kind === fixture.header.kind && row.id === fixture.header.id)
    const [local, remote] = copies(render([]))
    expect([local?.host, remote?.host]).toEqual(['local', 'ssh:box'])
    expect(remote.key).toBe(`${local.key}:host:ssh:box`)

    expect(itemsByHost(render([local.key]))).toEqual({ 'ssh:box': ['r1'] })
    expect(itemsByHost(render([remote.key]))).toEqual({ local: ['l1'] })

    const remoteOnly = render([remote.key], ['ssh:box'])
    expect(copies(remoteOnly).map((row) => row.key)).toEqual([remote.key])
    expect(itemsByHost(remoteOnly)).toEqual({})
    expect(itemsByHost(render([local.key], ['ssh:box']))['above host sections']).toContain('r1')
  })

  it('folds an empty group on its own host while the list stays flat', () => {
    const groupKeys = (collapsed: string[], hosts: ExecutionHostId[] = ['local', 'ssh:box']) =>
      drawnRows(
        hostSectionRows(
          [repo('a')],
          [worktree('a1', 'a')],
          [group('O', SSH), group('H', { ...SSH, parentGroupId: 'O' })],
          new Set(collapsed),
          hosts
        )
      ).flatMap((row) => (row.kind === 'group' ? [row.key] : []))
    const outer = 'project-group:O:host:ssh:box'
    const both = [outer, 'project-group:H:host:ssh:box']

    expect(groupKeys([])).toEqual(both)
    expect(groupKeys([], ['ssh:box'])).toEqual(both)
    expect(groupKeys([outer])).toEqual([outer])
    // The local fold of a same-named group belongs to the local copy only.
    expect(groupKeys(['project-group:O'])).toEqual(both)
  })

  it('keeps a child group drawn on the host whose parent copy is open', () => {
    const rows = drawnRows(
      hostSectionRows(
        nested.repos,
        nested.worktrees,
        nested.groups,
        new Set(['project-group:O:host:ssh:box'])
      )
    )
    expect(
      rows.filter((row) => row.kind !== 'project').map((row) => `${row.host} ${row.id}`)
    ).toEqual(['local O', 'local G', 'local l1', 'ssh:box O'])
  })
})

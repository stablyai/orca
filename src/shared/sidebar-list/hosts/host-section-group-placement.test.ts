import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { renderSidebarFeedRows } from '../feed/sidebar-feed-rows'
import { planSidebarRows } from '../sidebar-row-plan'
import { usesSidebarHostSections } from './host-filtering'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})
const worktree = (id: string, repoId: string, isPinned = false): Worktree => ({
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

function hostSectionRows(
  repos: Repo[],
  worktrees: Worktree[],
  projectGroups: ProjectGroup[],
  options: {
    visibleWorkspaceHostIds: ('local' | 'ssh:box')[] | null
    groupProjectsByHost?: boolean
  } = { visibleWorkspaceHostIds: ['local', 'ssh:box'] },
  collapsed = new Set<string>()
) {
  const plan = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees,
    repoMap: new Map(repos.map((entry) => [entry.id, entry])),
    repos,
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
  const view = {
    workspaceHostScope: 'all',
    defaultHostId: 'local',
    localHostLabel: 'local',
    ...options
  } as const
  const { sectionRows } = renderSidebarFeedRows(
    {
      plan,
      hostScoped: usesSidebarHostSections(view),
      workspaceHostOrder: [],
      orderedHostOptions: [
        { id: 'local', kind: 'local', label: 'local', detail: '', health: 'local' },
        { id: 'ssh:box', kind: 'ssh', label: 'box', detail: '', health: 'available' }
      ]
    },
    view,
    collapsed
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

  it('groups all hosts without a filter and omits workspaces under a collapsed host', () => {
    const rows = hostSectionRows(
      ungrouped,
      ungroupedRows,
      [],
      { visibleWorkspaceHostIds: null, groupProjectsByHost: true },
      new Set(['host:local'])
    )
    expect(
      rows.flatMap((row) => {
        if (row.type === 'host-header') {
          return [row.hostId]
        }
        return row.type === 'item' ? [row.worktree.id] : []
      })
    ).toEqual(['local', 'ssh:box', 'b1'])
  })

  it('preserves the unscoped pinned collapse until host headers are drawn', () => {
    const worktrees = [worktree('b1', 'b', true), worktree('b2', 'b')]
    const view = { visibleWorkspaceHostIds: null, groupProjectsByHost: true }
    const collapsed = new Set(['pinned'])
    const singleHost = hostSectionRows(ungrouped, worktrees, [], view, collapsed)
    expect(singleHost.map((row) => (row.type === 'item' ? row.worktree.id : row.key))).toEqual([
      'pinned',
      'repo:b',
      'b2'
    ])
    expect(singleHost[0]).not.toHaveProperty('collapseKey')

    const mixedHosts = hostSectionRows(
      ungrouped,
      [...worktrees, worktree('a1', 'a')],
      [],
      view,
      collapsed
    )
    expect(mixedHosts.find((row) => row.type === 'header' && row.key === 'pinned')).toMatchObject({
      collapseKey: 'pinned:host:ssh:box'
    })
    expect(mixedHosts.some((row) => row.type === 'item' && row.worktree.id === 'b1')).toBe(true)
  })

  it('keeps an explicitly selected SSH host’s pinned lane collapsed across grouping toggles', () => {
    const worktrees = [worktree('b1', 'b', true), worktree('b2', 'b')]
    const collapsed = new Set(['pinned:host:ssh:box'])
    for (const groupProjectsByHost of [false, true]) {
      const rows = hostSectionRows(
        ungrouped,
        worktrees,
        [],
        { visibleWorkspaceHostIds: ['ssh:box'], groupProjectsByHost },
        collapsed
      )
      expect(rows.map((row) => (row.type === 'item' ? row.worktree.id : row.key))).toEqual([
        'pinned',
        'repo:b',
        'b2'
      ])
      expect(rows[0]).toMatchObject({ collapseKey: 'pinned:host:ssh:box' })
    }
  })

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

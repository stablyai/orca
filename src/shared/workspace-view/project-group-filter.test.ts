import { describe, expect, it } from 'vitest'
import {
  filterWorkspaceRows,
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFactReader
} from './workspace-row-filters'
import {
  countSelectedProjectGroups,
  filterPendingCreationRefsForGroupFilter,
  filterProjectGroupsForGroupFilter,
  filterReposForGroupFilter,
  retainValidFilterProjectGroupIds,
  rowMatchesProjectGroupFilter,
  UNGROUPED_PROJECT_GROUP_FILTER_ID
} from './project-group-filter'

type Row = {
  id: string
  projectGroupId: string | null | undefined
  folder?: boolean
}

const read: WorkspaceRowFactReader<Row> = {
  isArchived: () => false,
  isInHiddenProject: () => false,
  isProjectHidden: () => false,
  isFolderWorkspace: (row) => row.folder === true,
  repoId: (row) => row.id,
  hostId: () => 'local',
  isOtherClient: () => false,
  isDefaultBranch: () => false,
  isAutomationCreated: () => false,
  isCliCreated: () => false,
  isDetachedHead: () => false,
  isMainWorktree: () => false,
  isSleeping: () => false,
  projectGroupId: (row) => row.projectGroupId
}

const rows: Row[] = [
  { id: 'work', projectGroupId: 'work' },
  { id: 'lab', projectGroupId: 'lab' },
  { id: 'child', projectGroupId: 'client' },
  { id: 'loose', projectGroupId: null },
  { id: 'unknown', projectGroupId: undefined },
  { id: 'folder', projectGroupId: 'work', folder: true }
]

function kept(selected: readonly string[]): string[] {
  return filterWorkspaceRows(
    rows,
    { ...NO_WORKSPACE_ROW_FILTERS, filterProjectGroupIds: selected },
    read
  ).map((row) => row.id)
}

const groups = [
  { id: 'work', parentGroupId: null },
  { id: 'lab', parentGroupId: null },
  { id: 'client', parentGroupId: 'work' }
]

describe('project group filter', () => {
  it('keeps every row when nothing is selected', () => {
    expect(kept([])).toEqual(['work', 'lab', 'child', 'loose', 'unknown', 'folder'])
  })

  it('keeps a selected group’s projects and folder workspaces', () => {
    expect(kept(['work'])).toEqual(['work', 'unknown', 'folder'])
  })

  it('keeps a nested group’s ancestors and drops its siblings', () => {
    expect(filterProjectGroupsForGroupFilter(groups, ['client']).map((group) => group.id)).toEqual([
      'work',
      'client'
    ])
    expect(kept(['client'])).toEqual(['child', 'unknown'])
  })

  it('includes ungrouped projects only when that choice is selected', () => {
    expect(rowMatchesProjectGroupFilter(null, [UNGROUPED_PROJECT_GROUP_FILTER_ID])).toBe(true)
    expect(kept([UNGROUPED_PROJECT_GROUP_FILTER_ID])).toEqual(['loose', 'unknown'])
  })

  it('keeps a row whose group the host did not send', () => {
    expect(rowMatchesProjectGroupFilter(undefined, ['work'])).toBe(true)
    expect(kept(['lab'])).toContain('unknown')
  })

  it('treats a known catalog repo that omits membership as ungrouped', () => {
    const catalog = [
      { id: 'a', projectGroupId: 'work' },
      { id: 'b' },
      { id: 'c', projectGroupId: null }
    ]
    expect(filterReposForGroupFilter(catalog, ['work']).map((repo) => repo.id)).toEqual(['a'])
    expect(
      filterReposForGroupFilter(catalog, [UNGROUPED_PROJECT_GROUP_FILTER_ID]).map((repo) => repo.id)
    ).toEqual(['b', 'c'])
  })

  it('treats a missing selection like an empty one when counting groups', () => {
    expect(countSelectedProjectGroups(undefined, ['work'])).toBe(0)
    expect(countSelectedProjectGroups([], ['work'])).toBe(0)
  })

  it('drops pending creations whose repo is outside the selected groups', () => {
    const refs = [
      { creationId: '1', repoId: 'a' },
      { creationId: '2', repoId: 'b' }
    ]
    const groupOf = (ref: { repoId: string }) => (ref.repoId === 'a' ? 'work' : 'lab')
    expect(
      filterPendingCreationRefsForGroupFilter(refs, ['work'], groupOf).map((ref) => ref.repoId)
    ).toEqual(['a'])
    expect(filterPendingCreationRefsForGroupFilter(refs, [], groupOf)).toEqual(refs)
  })

  it('keeps a creation whose host registration matches the selected group', () => {
    const refs = [
      { creationId: '1', repoId: 'shared', executionHostId: 'runtime:E' },
      { creationId: '2', repoId: 'shared', executionHostId: 'local' }
    ]
    const groupOf = (ref: { repoId: string; executionHostId?: string }) =>
      ref.executionHostId === 'runtime:E' ? 'work' : 'lab'
    expect(
      filterPendingCreationRefsForGroupFilter(refs, ['work'], groupOf).map((ref) => ref.creationId)
    ).toEqual(['1'])
  })

  it('prunes deleted group ids from the selection and keeps Ungrouped', () => {
    const selected = ['gone', 'work', UNGROUPED_PROJECT_GROUP_FILTER_ID]
    const next = retainValidFilterProjectGroupIds(selected, new Set(['work']))
    expect(next).toEqual(['work', UNGROUPED_PROJECT_GROUP_FILTER_ID])
    expect(retainValidFilterProjectGroupIds(selected, new Set(['gone', 'work']))).toBe(selected)
  })
})

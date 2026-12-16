import { describe, expect, it } from 'vitest'
import {
  filterWorkspaceRows,
  getWorkspaceStatusOnHost,
  NO_WORKSPACE_ROW_FILTERS,
  summarizeActiveWorkspaceFilters,
  type WorkspaceRowFactReader
} from './workspace-row-filters'

type Row = { id: string; status: string; folder?: boolean }

const facts: WorkspaceRowFactReader<Row> = {
  isArchived: () => false,
  isInHiddenProject: () => false,
  isProjectHidden: () => false,
  isFolderWorkspace: (row) => row.folder === true,
  repoId: () => 'repo',
  hostId: () => 'local',
  isOtherClient: () => false,
  isDefaultBranch: () => false,
  isAutomationCreated: () => false,
  isCliCreated: () => false,
  isDetachedHead: () => false,
  isMainWorktree: () => false,
  isSleeping: () => false,
  workspaceStatus: (row) => row.status
}

const rows: Row[] = [
  { id: 'a', status: 'todo' },
  { id: 'b', status: 'completed' },
  { id: 'c', status: 'in-review' },
  { id: 'd', status: 'completed', folder: true }
]

describe('Hide by status', () => {
  it('hides only the chosen statuses, folder workspaces included', () => {
    const shown = filterWorkspaceRows(
      rows,
      {
        ...NO_WORKSPACE_ROW_FILTERS,
        hideWorkspacesByStatus: true,
        hiddenWorkspaceStatusIds: ['completed', 'in-review']
      },
      facts
    )
    expect(shown.map((row) => row.id)).toEqual(['a'])
  })

  it('keeps every row while the filter is off, whatever statuses are chosen', () => {
    const filters = {
      ...NO_WORKSPACE_ROW_FILTERS,
      hiddenWorkspaceStatusIds: ['todo', 'completed']
    }
    expect(filterWorkspaceRows(rows, filters, facts).map((row) => row.id)).toEqual([
      'a',
      'b',
      'c',
      'd'
    ])
    expect(summarizeActiveWorkspaceFilters(filters, [], () => false).activeFilterCount).toBe(0)
  })

  it('counts as one filter however many statuses it hides', () => {
    expect(
      summarizeActiveWorkspaceFilters(
        {
          ...NO_WORKSPACE_ROW_FILTERS,
          hideWorkspacesByStatus: true,
          hiddenWorkspaceStatusIds: ['todo', 'in-review']
        },
        [],
        () => false
      ).activeFilterCount
    ).toBe(1)
  })
})

it("keeps a paired runtime's SSH row on its own status the listing host lacks", () => {
  const localColumns = [{ id: 'in-progress', label: 'In progress', color: 'blue', icon: 'circle' }]
  expect(
    getWorkspaceStatusOnHost(
      { workspaceStatus: 'host-only', runtimeOwnerEnvironmentId: 'env-1' },
      'ssh:box',
      localColumns
    )
  ).toBe('host-only')
})

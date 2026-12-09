import { describe, expect, it } from 'vitest'
import {
  NO_WORKSPACE_ROW_FILTERS,
  activeWorkspaceRowFilterKeys,
  changedWorkspaceRowFilters,
  filterWorkspaceRows,
  summarizeActiveWorkspaceFilters,
  type WorkspaceRowFactReader,
  type WorkspaceRowFilters
} from './workspace-row-filters'

type Row = { id: string; idleMs: number | null; main?: boolean; folder?: boolean }

const DAY = 86_400_000

const reader: WorkspaceRowFactReader<Row> = {
  isArchived: () => false,
  isInHiddenProject: () => false,
  isProjectHidden: () => false,
  isFolderWorkspace: (row) => row.folder === true,
  repoId: () => 'repo',
  hostId: () => null,
  isOtherClient: () => false,
  isDefaultBranch: () => false,
  isAutomationCreated: () => false,
  isCliCreated: () => false,
  isDetachedHead: () => false,
  isMainWorktree: (row) => row.main === true,
  isSleeping: () => false,
  idleMs: (row) => row.idleMs
}

const rows: Row[] = [
  { id: 'fresh', idleMs: 6 * DAY },
  { id: 'old', idleMs: 8 * DAY },
  { id: 'unknown', idleMs: null },
  { id: 'old-main', idleMs: 8 * DAY, main: true },
  { id: 'old-folder', idleMs: 8 * DAY, folder: true }
]

const on: WorkspaceRowFilters = {
  ...NO_WORKSPACE_ROW_FILTERS,
  hideInactiveWorkspaces: true,
  inactiveWorkspaceDays: 7
}

function ids(filters: WorkspaceRowFilters): string[] {
  return filterWorkspaceRows(rows, filters, reader).map((row) => row.id)
}

describe('hide inactive workspaces', () => {
  it('keeps every row while the filter is off', () => {
    expect(ids(NO_WORKSPACE_ROW_FILTERS)).toEqual([
      'fresh',
      'old',
      'unknown',
      'old-main',
      'old-folder'
    ])
  })

  it('hides only rows idle past the threshold', () => {
    expect(ids(on)).toEqual(['fresh', 'unknown', 'old-main', 'old-folder'])
  })

  it('reads a corrupt day count as the default', () => {
    expect(ids({ ...on, inactiveWorkspaceDays: 0 })).toEqual([
      'fresh',
      'unknown',
      'old-main',
      'old-folder'
    ])
  })

  it('leaves a day count out of the badge while the switch is off, but still resets it', () => {
    const filters = { ...NO_WORKSPACE_ROW_FILTERS, inactiveWorkspaceDays: 30 }
    expect(summarizeActiveWorkspaceFilters(filters, [], () => false).activeFilterCount).toBe(0)
    expect(activeWorkspaceRowFilterKeys(filters)).toEqual(['inactiveWorkspaceDays'])
    expect(changedWorkspaceRowFilters(filters, NO_WORKSPACE_ROW_FILTERS)).toEqual({
      inactiveWorkspaceDays: NO_WORKSPACE_ROW_FILTERS.inactiveWorkspaceDays
    })
  })

  it('counts the filter once and resets both of its fields', () => {
    const filters = { ...on, inactiveWorkspaceDays: 30 }
    expect(summarizeActiveWorkspaceFilters(filters, [], () => false).activeFilterCount).toBe(1)
    expect(activeWorkspaceRowFilterKeys(filters)).toEqual([
      'hideInactiveWorkspaces',
      'inactiveWorkspaceDays'
    ])
  })
})

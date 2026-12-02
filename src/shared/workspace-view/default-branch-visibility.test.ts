import { expect, it } from 'vitest'
import {
  activeWorkspaceRowFilterKeys,
  clearedWorkspaceRowFilters,
  filterWorkspaceRows,
  hidingWorkspaceRowKeys,
  NO_WORKSPACE_ROW_FILTERS,
  summarizeActiveWorkspaceFilters,
  type WorkspaceRowFactReader
} from './workspace-row-filters'
import { migrateDefaultBranchHiddenByDefault } from './default-branch-visibility'
import type { ExecutionHostId } from '../execution-host/execution-host'

it('hides the default branch once, announcing it only to profiles that showed it', () => {
  expect(migrateDefaultBranchHiddenByDefault({ hideDefaultBranchWorkspace: false })).toEqual({
    hideDefaultBranchWorkspace: true,
    defaultBranchHiddenNoticeSeen: false,
    _defaultBranchHiddenByDefaultMigrated: true
  })
  expect(migrateDefaultBranchHiddenByDefault({ hideDefaultBranchWorkspace: true })).toEqual({
    hideDefaultBranchWorkspace: true,
    defaultBranchHiddenNoticeSeen: true,
    _defaultBranchHiddenByDefaultMigrated: true
  })
  // A later Show must survive every restart after the move.
  expect(
    migrateDefaultBranchHiddenByDefault({
      hideDefaultBranchWorkspace: false,
      _defaultBranchHiddenByDefaultMigrated: true
    })
  ).toBeNull()
})

it('keeps the default-branch hide through Clear filters and out of the badge, but lets reveal lift it', () => {
  const filters = {
    ...NO_WORKSPACE_ROW_FILTERS,
    hideDefaultBranchWorkspace: true,
    hideCliCreatedWorkspaces: true
  }
  expect(clearedWorkspaceRowFilters(filters)).toEqual({
    ...NO_WORKSPACE_ROW_FILTERS,
    hideDefaultBranchWorkspace: true
  })
  expect(activeWorkspaceRowFilterKeys(filters)).toEqual(['hideCliCreatedWorkspaces'])
  expect(summarizeActiveWorkspaceFilters(filters, [], () => false).activeFilterCount).toBe(1)
  expect(hidingWorkspaceRowKeys(filters)).toEqual([
    'hideCliCreatedWorkspaces',
    'hideDefaultBranchWorkspace'
  ])
})

it("never hides a project's only listed checkout, whatever else hides its other workspaces", () => {
  type Row = {
    id: string
    repoId: string
    isDefault: boolean
    sleeping?: boolean
    host?: ExecutionHostId
  }
  const rows: Row[] = [
    { id: 'a-main', repoId: 'a', isDefault: true },
    { id: 'a-feature', repoId: 'a', isDefault: false },
    { id: 'b-main', repoId: 'b', isDefault: true },
    // Hide sleeping sweeps c's only other workspace; c's main must stay (#8873).
    { id: 'c-main', repoId: 'c', isDefault: true, sleeping: true },
    { id: 'c-sleepy', repoId: 'c', isDefault: false, sleeping: true },
    // d's other workspace lives on another host; d's local copy keeps its main.
    { id: 'd-main', repoId: 'd', isDefault: true },
    { id: 'd-remote', repoId: 'd', isDefault: false, host: 'runtime:server' }
  ]
  const read: WorkspaceRowFactReader<Row> = {
    isArchived: () => false,
    isInHiddenProject: () => false,
    isProjectHidden: () => false,
    isFolderWorkspace: () => false,
    repoId: (row) => row.repoId,
    hostId: (row) => row.host ?? 'local',
    isOtherClient: () => false,
    isDefaultBranch: (row) => row.isDefault,
    isAutomationCreated: () => false,
    isCliCreated: () => false,
    isDetachedHead: () => false,
    isMainWorktree: (row) => row.isDefault,
    isSleeping: (row) => row.sleeping === true
  }
  const visible = filterWorkspaceRows(
    rows,
    {
      ...NO_WORKSPACE_ROW_FILTERS,
      hideDefaultBranchWorkspace: true,
      hideSleepingWorkspaces: true,
      visibleHostIds: ['local']
    },
    read
  )
  expect(visible.map((row) => row.id)).toEqual(['a-feature', 'b-main', 'c-main', 'd-main'])
})

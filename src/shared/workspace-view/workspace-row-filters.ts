import { parseExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import { getWorkspaceStatus } from '../workspace/status/workspace-statuses'
import type { WorkspaceStatus, WorkspaceStatusDefinition } from '../worktree/types'
import { DONE_WORKSPACE_STATUS_ID } from '../workspace/status/workspace-status-defaults'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import {
  WORKSPACE_KINDS,
  WORKSPACE_KIND_SWITCH,
  type WorkspaceKind,
  type WorkspaceKindSwitches
} from '../worktree/visibility/workspace-kinds'

/** Persisted Workspace options filters shared across surfaces. */
export type WorkspaceRowFilters = WorkspaceKindSwitches & {
  hideSleepingWorkspaces: boolean
  /** Keeps each project's main workspace out of the "Hide sleeping" sweep. Absent means on (#8873). */
  alwaysShowDefaultBranchWorkspace?: boolean
  hideWorkspacesFromOtherDevices: boolean
  hideWorkspacesByStatus: boolean
  /** The statuses "Hide by status" hides; read only while that filter is on. */
  hiddenWorkspaceStatusIds: readonly string[]
  filterRepoIds: readonly string[]
  /** The hosts shown; null shows every host. */
  visibleHostIds: readonly ExecutionHostId[] | null
}

/** Exhaustive mapping from each filter to its PersistedUIState field. */
export const WORKSPACE_ROW_FILTER_UI_FIELDS = {
  hideSleepingWorkspaces: 'hideSleepingWorkspaces',
  alwaysShowDefaultBranchWorkspace: 'alwaysShowDefaultBranchWorkspace',
  hideDefaultBranchWorkspace: 'hideDefaultBranchWorkspace',
  hideAutomationGeneratedWorkspaces: 'hideAutomationGeneratedWorkspaces',
  hideCliCreatedWorkspaces: 'hideCliCreatedWorkspaces',
  hideDetachedHeadWorkspaces: 'hideDetachedHeadWorkspaces',
  hideWorkspacesFromOtherDevices: 'hideWorkspacesFromOtherDevices',
  hideWorkspacesByStatus: 'hideWorkspacesByStatus',
  hiddenWorkspaceStatusIds: 'hiddenWorkspaceStatusIds',
  filterRepoIds: 'filterRepoIds',
  visibleHostIds: 'visibleWorkspaceHostIds'
} as const satisfies { [Key in keyof WorkspaceRowFilters]: keyof PersistedUIState }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a literal that satisfies a mapped type over WorkspaceRowFilters.
export const WORKSPACE_ROW_FILTER_KEYS = Object.keys(
  WORKSPACE_ROW_FILTER_UI_FIELDS
) as readonly (keyof WorkspaceRowFilters)[]

/** Every filter off, the default-branch exemption on, every project and host shown. */
export const NO_WORKSPACE_ROW_FILTERS: WorkspaceRowFilters = {
  hideSleepingWorkspaces: false,
  alwaysShowDefaultBranchWorkspace: true,
  hideDefaultBranchWorkspace: false,
  hideAutomationGeneratedWorkspaces: false,
  hideCliCreatedWorkspaces: false,
  hideDetachedHeadWorkspaces: false,
  hideWorkspacesFromOtherDevices: false,
  hideWorkspacesByStatus: false,
  hiddenWorkspaceStatusIds: [DONE_WORKSPACE_STATUS_ID],
  filterRepoIds: [],
  visibleHostIds: null
}

/** Desktop derives facts from worktrees/tabs; mobile reads host-stamped facts. Missing older-host facts read false to keep rows visible. */
export type WorkspaceRowFactReader<Row> = {
  isArchived: (row: Row) => boolean
  /** The row's own host copy of its project is hidden; not a filter, so Clear filters never lifts it. */
  isInHiddenProject: (row: Row) => boolean
  /** Every copy of the project is hidden; a filter naming it selects nothing visible, so it is ignored. */
  isProjectHidden: (repoId: string) => boolean
  /** A folder workspace follows only the host, other-client and status filters (useSidebarHostVisibleScope). */
  isFolderWorkspace: (row: Row) => boolean
  repoId: (row: Row) => string
  /** Null when the row's host cannot be resolved; a host filter then hides it. */
  hostId: (row: Row) => ExecutionHostId | null
  isOtherClient: (row: Row) => boolean
  isDefaultBranch: (row: Row) => boolean
  isAutomationCreated: (row: Row) => boolean
  isCliCreated: (row: Row) => boolean
  isDetachedHead: (row: Row) => boolean
  isMainWorktree: (row: Row) => boolean
  isSleeping: (row: Row) => boolean
  /** The row's board status id, resolved against its host's columns. */
  workspaceStatus: (row: Row) => string
}

/** One switch per status, plus each hidden id no column lists (deleted, or a paired host's), so none hides rows unseen. */
export function workspaceStatusFilterChoices(
  statuses: readonly WorkspaceStatusDefinition[],
  hiddenIds: readonly string[]
): readonly WorkspaceStatusDefinition[] {
  const listed = new Set(statuses.map((status) => status.id))
  const unlisted = [...new Set(hiddenIds)].filter((id) => !listed.has(id))
  return unlisted.length > 0
    ? [...statuses, ...unlisted.map((id) => ({ id, label: id }))]
    : statuses
}

/** "Hide by status" is a hard boundary: a hidden-status row stays out even as a visible child's ancestor. */
export function isHiddenByWorkspaceStatus<Row>(
  filters: Pick<WorkspaceRowFilters, 'hideWorkspacesByStatus' | 'hiddenWorkspaceStatusIds'>,
  read: Pick<WorkspaceRowFactReader<Row>, 'workspaceStatus'>,
  row: Row
): boolean {
  return (
    filters.hideWorkspacesByStatus &&
    filters.hiddenWorkspaceStatusIds.includes(read.workspaceStatus(row))
  )
}

/** A row's status as its own host files it. A paired runtime's row (incl. its SSH rows) keeps its id: the
 *  listing host's columns may lack that runtime's own, and their default would misfile it. */
export function getWorkspaceStatusOnHost(
  row: { workspaceStatus?: WorkspaceStatus; runtimeOwnerEnvironmentId?: string },
  hostId: string | null | undefined,
  statuses: readonly WorkspaceStatusDefinition[]
): string {
  const runtimeOwned =
    !!row.runtimeOwnerEnvironmentId?.trim() || parseExecutionHostId(hostId)?.kind === 'runtime'
  return runtimeOwned && row.workspaceStatus
    ? row.workspaceStatus
    : getWorkspaceStatus(row, statuses)
}

/** Exempt the main checkout from sleeping sweeps, including detached/offline mains that may be a project’s only entry point (#8873). */
export function isSleepingSweepExempt(
  isMainWorktree: boolean,
  alwaysShowDefaultBranchWorkspace: boolean | undefined
): boolean {
  return alwaysShowDefaultBranchWorkspace !== false && isMainWorktree
}

export function sweepsSleepingMainWorktrees(
  filters: Pick<WorkspaceRowFilters, 'hideSleepingWorkspaces' | 'alwaysShowDefaultBranchWorkspace'>
): boolean {
  return (
    filters.hideSleepingWorkspaces &&
    !isSleepingSweepExempt(true, filters.alwaysShowDefaultBranchWorkspace)
  )
}

const KIND_READERS: Record<
  WorkspaceKind,
  <Row>(read: WorkspaceRowFactReader<Row>, row: Row) => boolean
> = {
  defaultBranch: (read, row) => read.isDefaultBranch(row),
  automationCreated: (read, row) => read.isAutomationCreated(row),
  cliCreated: (read, row) => read.isCliCreated(row),
  detachedHead: (read, row) => read.isDetachedHead(row)
}

/** Build host/project sets once for the whole row filter pass. */
function buildWorkspaceRowPredicate<Row>(
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): (row: Row) => boolean {
  const listedFilterIds =
    filters.filterRepoIds.length > 0
      ? filters.filterRepoIds.filter((id) => !read.isProjectHidden(id))
      : filters.filterRepoIds
  const repoIds = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  const hostIds = filters.visibleHostIds ? new Set(filters.visibleHostIds) : null
  const hiddenStatusIds = filters.hideWorkspacesByStatus
    ? new Set(filters.hiddenWorkspaceStatusIds)
    : null
  let activeKindReaders: (<R>(reader: WorkspaceRowFactReader<R>, item: R) => boolean)[] | undefined
  for (let i = 0; i < WORKSPACE_KINDS.length; i += 1) {
    const kind = WORKSPACE_KINDS[i]
    if (filters[WORKSPACE_KIND_SWITCH[kind]]) {
      ;(activeKindReaders ??= []).push(KIND_READERS[kind])
    }
  }
  return (row) => {
    if (read.isArchived(row) || read.isInHiddenProject(row)) {
      return false
    }
    if (filters.hideWorkspacesFromOtherDevices && read.isOtherClient(row)) {
      return false
    }
    if (hostIds) {
      const hostId = read.hostId(row)
      if (hostId === null || !hostIds.has(hostId)) {
        return false
      }
    }
    if (hiddenStatusIds?.has(read.workspaceStatus(row))) {
      return false
    }
    if (read.isFolderWorkspace(row)) {
      return true
    }
    if (activeKindReaders) {
      for (let i = 0; i < activeKindReaders.length; i += 1) {
        if (activeKindReaders[i](read, row)) {
          return false
        }
      }
    }
    if (repoIds && !repoIds.has(read.repoId(row))) {
      return false
    }
    // Explicit hides still win; the exemption covers only the sleeping sweep.
    return (
      !filters.hideSleepingWorkspaces ||
      isSleepingSweepExempt(read.isMainWorktree(row), filters.alwaysShowDefaultBranchWorkspace) ||
      !read.isSleeping(row)
    )
  }
}

/** The rows the Workspace options filters keep, in their given order. */
export function filterWorkspaceRows<Row>(
  rows: readonly Row[],
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): Row[] {
  return rows.filter(buildWorkspaceRowPredicate(filters, read))
}

/** The filters `target` sets differently from `current`; the exemption's absence means on. */
export function changedWorkspaceRowFilters(
  current: WorkspaceRowFilters,
  target: WorkspaceRowFilters
): Partial<WorkspaceRowFilters> {
  const changed: Partial<WorkspaceRowFilters> = {}
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    const from = comparableFilterValue(current, key)
    const to = comparableFilterValue(target, key)
    const same =
      Array.isArray(from) && Array.isArray(to)
        ? from.length === to.length && from.every((value, i) => value === to[i])
        : from === to
    if (!same) {
      Object.assign(changed, { [key]: target[key] })
    }
  }
  return changed
}

function comparableFilterValue(
  filters: WorkspaceRowFilters,
  key: keyof WorkspaceRowFilters
): WorkspaceRowFilters[keyof WorkspaceRowFilters] {
  if (key === 'alwaysShowDefaultBranchWorkspace') {
    return filters.alwaysShowDefaultBranchWorkspace !== false
  }
  // The chosen statuses only narrow while "Hide by status" is on.
  if (key === 'hiddenWorkspaceStatusIds' && !filters.hideWorkspacesByStatus) {
    return NO_WORKSPACE_ROW_FILTERS.hiddenWorkspaceStatusIds
  }
  return filters[key]
}

/** The filters set away from their defaults: what Clear filters resets. */
export function activeWorkspaceRowFilterKeys(
  filters: WorkspaceRowFilters
): (keyof WorkspaceRowFilters)[] {
  const changed = changedWorkspaceRowFilters(filters, NO_WORKSPACE_ROW_FILTERS)
  return WORKSPACE_ROW_FILTER_KEYS.filter((key) => key in changed)
}

/** An effective restriction without a listed project still needs a way to clear it. */
export function summarizeActiveWorkspaceFilters(
  filters: WorkspaceRowFilters,
  listedProjects: readonly { repoIds: readonly string[] }[],
  isProjectHidden: (repoId: string) => boolean
): {
  activeFilterCount: number
  projectFilterCount: number
  selectedProjectCount: number
  /** The project picker can't clear it: it lists one project or less, or none of the selected ones. */
  showClearProjectFilter: boolean
} {
  const counted = activeWorkspaceRowFilterKeys(filters).filter(
    (key) =>
      key !== 'filterRepoIds' &&
      // "Hide by status" counts once, whichever statuses it hides.
      key !== 'hiddenWorkspaceStatusIds' &&
      // Disabling the exemption narrows only an active sleeping sweep.
      (key !== 'alwaysShowDefaultBranchWorkspace' || filters.hideSleepingWorkspaces)
  )
  const selectedProjectCount = listedProjects.filter(({ repoIds }) =>
    repoIds.some((id) => filters.filterRepoIds.includes(id))
  ).length
  const projectFilterCount =
    selectedProjectCount || Number(filters.filterRepoIds.some((id) => !isProjectHidden(id)))
  return {
    activeFilterCount: counted.length + projectFilterCount,
    projectFilterCount,
    selectedProjectCount,
    showClearProjectFilter:
      projectFilterCount > 0 && (listedProjects.length <= 1 || selectedProjectCount === 0)
  }
}

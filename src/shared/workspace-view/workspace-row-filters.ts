import type { ExecutionHostId } from '../execution-host/execution-host'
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
  /** A folder workspace follows only the host and other-client filters (useSidebarHostVisibleScope). */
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
}

/** Exempt the main checkout from sleeping sweeps, including detached/offline mains that may be a project’s only entry point (#8873). */
export function isSleepingSweepExempt(
  isMainWorktree: boolean,
  alwaysShowDefaultBranchWorkspace: boolean | undefined
): boolean {
  return alwaysShowDefaultBranchWorkspace !== false && isMainWorktree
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

function repoCopyKey<Row>(read: WorkspaceRowFactReader<Row>, row: Row): string {
  return `${read.hostId(row) ?? ''}\u0000${read.repoId(row)}`
}

/** Project copies (per host) that still list another workspace once every other filter has run. */
function defaultBranchHideableRepoCopies<Row>(
  rows: readonly Row[],
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): Set<string> {
  const passesOtherFilters = buildWorkspaceRowPredicate(
    { ...filters, hideDefaultBranchWorkspace: false },
    read
  )
  const keys = new Set<string>()
  for (const row of rows) {
    if (!read.isFolderWorkspace(row) && !read.isDefaultBranch(row) && passesOtherFilters(row)) {
      keys.add(repoCopyKey(read, row))
    }
  }
  return keys
}

/** The default-branch hide never empties a project: it applies only where another workspace stays listed. */
export function withDefaultBranchHideScope<Row>(
  rows: readonly Row[],
  filters: WorkspaceRowFilters,
  read: WorkspaceRowFactReader<Row>
): WorkspaceRowFactReader<Row> {
  if (!filters.hideDefaultBranchWorkspace) {
    return read
  }
  const hideable = defaultBranchHideableRepoCopies(rows, filters, read)
  return {
    ...read,
    isDefaultBranch: (row) => read.isDefaultBranch(row) && hideable.has(repoCopyKey(read, row))
  }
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
  return rows.filter(
    buildWorkspaceRowPredicate(filters, withDefaultBranchHideScope(rows, filters, read))
  )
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
  return key === 'alwaysShowDefaultBranchWorkspace'
    ? filters.alwaysShowDefaultBranchWorkspace !== false
    : filters[key]
}

/** Saved preferences, not filters: Clear filters keeps them and the badge never counts them. */
const WORKSPACE_ROW_PREFERENCE_KEYS = [
  'hideDefaultBranchWorkspace'
] as const satisfies readonly (keyof WorkspaceRowFilters)[]

/** What Clear filters leaves: no filters, with the saved preferences kept. */
export function clearedWorkspaceRowFilters(filters: WorkspaceRowFilters): WorkspaceRowFilters {
  const cleared = { ...NO_WORKSPACE_ROW_FILTERS }
  for (const key of WORKSPACE_ROW_PREFERENCE_KEYS) {
    cleared[key] = filters[key]
  }
  return cleared
}

/** The filters set away from their defaults: what Clear filters resets. */
export function activeWorkspaceRowFilterKeys(
  filters: WorkspaceRowFilters
): (keyof WorkspaceRowFilters)[] {
  const changed = changedWorkspaceRowFilters(filters, clearedWorkspaceRowFilters(filters))
  return WORKSPACE_ROW_FILTER_KEYS.filter((key) => key in changed)
}

/** Everything hiding rows, filters and preferences alike: what revealing a workspace may lift. */
export function hidingWorkspaceRowKeys(
  filters: WorkspaceRowFilters
): (keyof WorkspaceRowFilters)[] {
  const preferences = WORKSPACE_ROW_PREFERENCE_KEYS.filter((key) => filters[key])
  return [...activeWorkspaceRowFilterKeys(filters), ...preferences]
}

/** Pluralized "N filter(s)" for an options trigger's tooltip and accessibility label. */
export function formatActiveFilterLabel(count: number): string {
  return `${count} ${count === 1 ? 'filter' : 'filters'}`
}

/** The active-filter count as an options trigger's corner badge shows it. */
export function formatActiveFilterBadge(count: number): string {
  return count > 9 ? '9+' : String(count)
}

/** An effective restriction without a listed project still needs a way to clear it. */
export function summarizeActiveWorkspaceFilters(
  filters: WorkspaceRowFilters,
  knownRepoIds: readonly string[],
  isProjectHidden: (repoId: string) => boolean
): { activeFilterCount: number; projectFilterCount: number; selectedRepoCount: number } {
  const counted = activeWorkspaceRowFilterKeys(filters).filter(
    (key) =>
      key !== 'filterRepoIds' &&
      // Disabling the exemption narrows only an active sleeping sweep.
      (key !== 'alwaysShowDefaultBranchWorkspace' || filters.hideSleepingWorkspaces)
  )
  const selectedRepoCount = knownRepoIds.filter((id) => filters.filterRepoIds.includes(id)).length
  const projectFilterCount =
    selectedRepoCount || Number(filters.filterRepoIds.some((id) => !isProjectHidden(id)))
  return {
    activeFilterCount: counted.length + projectFilterCount,
    projectFilterCount,
    selectedRepoCount
  }
}

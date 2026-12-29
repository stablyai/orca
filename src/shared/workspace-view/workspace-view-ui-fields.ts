import type { ProjectGroup } from '../project/groups/project-group-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { WORKSPACE_ROW_FILTER_UI_FIELDS } from './workspace-row-filters'

/** The non-filter UI state a host's own phone mirrors through ui.get/ui.set. */
export const WORKSPACE_VIEW_UI_FIELDS = [
  'groupBy',
  'sortBy',
  'projectOrderBy',
  'worktreeCardProperties',
  'agentActivityDisplayMode',
  'collapsedGroups',
  'workspaceStatuses',
  // Keep the legacy scope for older readers and as fallback when no host list is saved.
  'workspaceHostScope'
] as const satisfies readonly (keyof PersistedUIState)[]

export const WORKSPACE_FILTER_UI_FIELDS = [
  ...Object.values(WORKSPACE_ROW_FILTER_UI_FIELDS),
  'groupBy',
  'workspaceHostScope'
] as const

/** Group headers can be the only matching text. Sorting alone does not affect visibility. */
export function workspaceFilterSnapshot(
  ui: Partial<Record<(typeof WORKSPACE_FILTER_UI_FIELDS)[number], unknown>> & {
    workspaceStatuses?: readonly { id: string; label: string }[]
  },
  includeStatuses = false
) {
  const snapshot = Object.fromEntries(
    WORKSPACE_FILTER_UI_FIELDS.filter((key) => ui[key] !== undefined).map((key) => [key, ui[key]])
  )
  // A Feed revision identifies the rows, but the phone gets its column names from ui.get.
  if (includeStatuses) {
    snapshot.workspaceStatuses = ui.workspaceStatuses?.map(({ id, label }) => ({ id, label })) ?? []
  }
  return snapshot
}

// A relayed worktree can keep its path after a rename, or change which
// filters hide it while another server holds up the phone's batch.
export function workspaceSearchRowFlags(
  row: Readonly<Record<string, unknown>>,
  filters: Partial<Record<(typeof WORKSPACE_FILTER_UI_FIELDS)[number], unknown>>
): string[] {
  const flags: string[] = []
  const branch = typeof row.branch === 'string' ? row.branch : ''
  const main = row.isMainWorktree ?? /^(refs\/heads\/)?(main|master)$/.test(branch)
  const defaultBranch = row.defaultBranch ?? (main && branch.trim() !== '')
  if (filters.hideDefaultBranchWorkspace && defaultBranch) {
    flags.push('default')
  }
  if (filters.hideCliCreatedWorkspaces && row.cliCreated) {
    flags.push('cli')
  }
  if (filters.hideAutomationGeneratedWorkspaces && row.automationCreated) {
    flags.push('automation')
  }
  if (filters.hideDetachedHeadWorkspaces && row.detachedHead) {
    flags.push('detached')
  }
  if (filters.hideWorkspacesFromOtherDevices && row.desktopOtherClient) {
    flags.push('other')
  }
  const active =
    row.hasHostSidebarActivity ??
    (row.unread || (row.status ? row.status !== 'inactive' : Number(row.liveTerminalCount) > 0))
  if (
    filters.hideSleepingWorkspaces &&
    !active &&
    !(main && filters.alwaysShowDefaultBranchWorkspace !== false)
  ) {
    flags.push('sleeping')
  }
  return flags
}

// Only a matching project's own path can justify the confirmation, not changes to other groups.
export function workspaceSearchProject(
  repo: { displayName: string; projectGroupId?: string | null },
  groupById: (id: string) => ProjectGroup | null | undefined
) {
  const groups: { id: string; name: string | null }[] = []
  const seen = new Set<string>()
  let id = repo.projectGroupId
  while (id && !seen.has(id)) {
    seen.add(id)
    const group = groupById(id)
    groups.push({ id, name: group?.name ?? null })
    id = group?.parentGroupId
  }
  return { displayName: repo.displayName, groups }
}

/** Every UI field behind the phone's Workspace options: the filters plus the fields above. */
export const ALL_WORKSPACE_VIEW_UI_FIELDS: readonly (keyof PersistedUIState)[] = [
  ...Object.values(WORKSPACE_ROW_FILTER_UI_FIELDS),
  ...WORKSPACE_VIEW_UI_FIELDS
]

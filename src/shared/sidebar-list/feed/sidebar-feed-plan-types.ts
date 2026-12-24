import type { ExecutionHostId, ExecutionHostScope } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import type { WorkspaceRowFilters } from '../../workspace-view/workspace-row-filters'
import type { WorkspaceSortBy as SortBy } from '../../workspace-view/workspace-row-sort'
import type { WorktreeLineage } from '../../worktree/lineage-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import type { HostSectionOption, HostSectionRow } from '../hosts/host-section-rows'
import type { ProjectWindowScope } from '../project-window-scope'
import type { PinnedWorktreeDisplayPolicy, Row, WorktreeGroupBy } from '../row-types'
import type { ProjectSectionModel } from '../sections/project-section-grouping'
import type { planSidebarRows } from '../sidebar-row-plan'

/** The host's view settings a reader shows the list with; the host's own phone reads them off ui.get. */
export type SidebarFeedView = {
  groupBy: WorktreeGroupBy
  sortBy: SortBy
  projectOrderBy: ProjectOrderBy
  collapsedGroups: ReadonlySet<string>
  filters: WorkspaceRowFilters
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  /** The host the desktop has focused (its settings' active runtime), where unowned rows land. */
  defaultHostId: ExecutionHostId
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>
  /** The listed host's name for itself when the user has not renamed it. */
  localHostLabel: string
  /** The desktop window's own saved host order, which it writes; a phone reads the host's. */
  workspaceHostOrder?: readonly ExecutionHostId[]
  /** Remote hosts hidden on this client; not a sidebar filter, so Clear filters never lifts it. */
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
}

/** The catalog the feed does not carry: every host's repos (repo.list), groups and projects. */
export type SidebarFeedCatalog = {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  projectGrouping: ProjectSectionModel
}

export type SidebarFeedRows = {
  visibleWorktrees: Worktree[]
  rows: Row[]
  sectionRows: HostSectionRow[]
  /** Row keys of every occurrence of the desktop's open workspace; a pinned duplicate shows twice. */
  activeRowKeys: ReadonlySet<string>
}

export type SidebarFeedPlan = {
  visibleWorktrees: Worktree[]
  plan: ReturnType<typeof planSidebarRows>
  worktreeMap: Map<string, Worktree>
  lineageById: Record<string, WorktreeLineage>
  placeholderRepoIds: Set<string>
  visibleProjectGroups: readonly ProjectGroup[]
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  orderedHostOptions: HostSectionOption[]
  allHostOptionIds: readonly ExecutionHostId[]
  hostScoped: boolean
  projectWindowScope?: ProjectWindowScope
}

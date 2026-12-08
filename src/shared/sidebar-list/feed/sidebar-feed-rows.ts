import { parseExecutionHostId } from '../../execution-host/execution-host'
import { deferHostSectionCollapse, scopeHostSectionCollapse } from '../hosts/host-section-collapse'
import { addHostSectionRows } from '../hosts/host-section-rows'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow
} from '../project-window-scope'
import { collectActiveRowKeys } from '../selection/active-workspace'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import { indexSidebarFeed, rankSidebarFeedWorktrees } from './sidebar-feed-index'
import type { FeedLineagePolicy } from './sidebar-feed-lineage-parents'
import type { SidebarFeedView } from './sidebar-feed-view'
import {
  planSidebarFeedRows,
  type SidebarFeedCatalog,
  type SidebarFeedPlan,
  type SidebarFeedRows
} from './plan-sidebar-feed-rows'

export type { SidebarFeedView } from './sidebar-feed-view'
export {
  planSidebarFeedRows,
  type SidebarFeedCatalog,
  type SidebarFeedPlan,
  type SidebarFeedRows
} from './plan-sidebar-feed-rows'

/** The planned rows under `collapsedGroups`, wrapped in host sections. */
export function renderSidebarFeedRows(
  planned: Pick<
    SidebarFeedPlan,
    'plan' | 'orderedHostOptions' | 'hostScoped' | 'projectWindowScope'
  >,
  view: Pick<
    SidebarFeedView,
    | 'groupBy'
    | 'workspaceHostScope'
    | 'visibleWorkspaceHostIds'
    | 'defaultHostId'
    | 'localHostLabel'
  >,
  collapsedGroups: ReadonlySet<string>,
  forceCollapseHosts = false
): Pick<SidebarFeedRows, 'rows' | 'sectionRows'> {
  if (planned.projectWindowScope) {
    const collapsed = filterCollapsedGroupsForProjectWindow(collapsedGroups)
    const rawRows = planned.plan.render(collapsed)
    const rows = filterRowsForProjectWindow(rawRows, planned.projectWindowScope)
    return { rows, sectionRows: rows }
  }
  const collapsed = new Set(collapsedGroups)
  const rowCollapsed = planned.hostScoped
    ? deferHostSectionCollapse(collapsed, view.groupBy === 'host')
    : collapsed
  const rows = planned.plan.render(rowCollapsed)
  const sectioned = addHostSectionRows({
    rows,
    hostOptions: planned.orderedHostOptions,
    workspaceHostScope: view.workspaceHostScope,
    visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
    defaultHostId: view.defaultHostId,
    localHostLabel: view.localHostLabel,
    collapsedHostKeys: collapsed,
    forceCollapseHosts,
    groupByHost: view.groupBy === 'host',
    hostWorkspaceCounts:
      view.groupBy === 'host' ? planned.plan.hostWorkspaceCounts(rowCollapsed) : undefined
  })
  const sectionRows = planned.hostScoped
    ? scopeHostSectionCollapse({ rows: sectioned, plannedRows: rows, collapsedGroups: collapsed })
    : sectioned
  return { rows, sectionRows }
}

/** Build from published host inputs through shared filters/grouping without a clock; transient window overlays/cards stay outside. */
export function buildSidebarFeedRows(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  extras: SidebarFeedWindowExtras & FeedLineagePolicy = {}
): SidebarFeedRows {
  const index = indexSidebarFeed(domains, catalog.repos, extras)
  const ranked = rankSidebarFeedWorktrees(index, view.sortBy)
  const planned = planSidebarFeedRows(domains, index, catalog, view, ranked, extras)
  const { rows, sectionRows } = renderSidebarFeedRows(planned, view, view.collapsedGroups)
  const active = {
    worktreeId: domains.desktop?.desktopActive.worktreeId ?? null,
    hostId: parseExecutionHostId(domains.desktop?.desktopActive.hostId)?.id ?? null
  }
  return {
    visibleWorktrees: planned.visibleWorktrees,
    rows,
    sectionRows,
    activeRowKeys: collectActiveRowKeys(sectionRows, active)
  }
}

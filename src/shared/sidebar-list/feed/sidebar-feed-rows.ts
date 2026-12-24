import { parseExecutionHostId } from '../../execution-host/execution-host'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow
} from '../project-window-scope'
import { renderSidebarLayoutRows } from '../sections/sidebar-layout-renderer'
import { collectActiveRowKeys } from '../selection/active-workspace'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import { indexSidebarFeed, rankSidebarFeedWorktrees } from './sidebar-feed-index'
import type { FeedLineagePolicy } from './sidebar-feed-lineage-parents'
import {
  planSidebarFeedRows,
  type SidebarFeedCatalog,
  type SidebarFeedPlan,
  type SidebarFeedRows,
  type SidebarFeedView
} from './plan-sidebar-feed-rows'

export {
  planSidebarFeedRows,
  type SidebarFeedCatalog,
  type SidebarFeedPlan,
  type SidebarFeedRows,
  type SidebarFeedView
} from './plan-sidebar-feed-rows'

/** The planned rows under `collapsedGroups`, wrapped in host sections when the layout says so. */
export function renderSidebarFeedRows(
  planned: Pick<
    SidebarFeedPlan,
    'plan' | 'orderedHostOptions' | 'hostLayout' | 'projectWindowScope'
  >,
  view: Pick<
    SidebarFeedView,
    'workspaceHostScope' | 'visibleWorkspaceHostIds' | 'defaultHostId' | 'localHostLabel'
  >,
  collapsedGroups: ReadonlySet<string>,
  forceCollapseHosts = false
): Pick<SidebarFeedRows, 'rows' | 'sectionRows'> {
  if (planned.projectWindowScope) {
    const collapsed = filterCollapsedGroupsForProjectWindow(
      collapsedGroups,
      planned.projectWindowScope
    )
    const rawRows = planned.plan.render(collapsed)
    const rows = filterRowsForProjectWindow(rawRows, planned.projectWindowScope)
    return { rows, sectionRows: rows }
  }
  return renderSidebarLayoutRows({
    plan: planned.plan,
    hostLayout: planned.hostLayout,
    hostOptions: planned.orderedHostOptions,
    workspaceHostScope: view.workspaceHostScope,
    visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
    defaultHostId: view.defaultHostId,
    localHostLabel: view.localHostLabel,
    collapsedGroups,
    forceCollapseHosts
  })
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

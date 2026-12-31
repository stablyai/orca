import { parseExecutionHostId } from '../../execution-host/execution-host'
import type { SidebarFeedCatalog } from '../catalog/sidebar-feed-catalog'
import { mayDrawHostSections } from '../hosts/host-filtering'
import { deferHostSectionCollapse, scopeHostSectionCollapse } from '../hosts/host-section-collapse'
import { addHostSectionRows, type HostSectionRow } from '../hosts/host-section-rows'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow
} from '../project-window-scope'
import type { Row } from '../row-types'
import type { Worktree } from '../../worktree/types'
import { collectActiveRowKeys } from '../selection/active-workspace'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import {
  indexSidebarFeed,
  rankSidebarFeedDoneLane,
  rankSidebarFeedWorktrees
} from './sidebar-feed-index'
import type { FeedLineagePolicy } from './sidebar-feed-lineage-parents'
import {
  planSidebarFeedRows,
  type SidebarFeedPlan,
  type SidebarFeedView
} from './plan-sidebar-feed-rows'

export { planSidebarFeedRows, type SidebarFeedView } from './plan-sidebar-feed-rows'

export type SidebarFeedRows = {
  visibleWorktrees: Worktree[]
  /** Forced rows only the filters hid, by each row's own host identity. */
  filterHiddenIdentities: ReadonlySet<string>
  rows: Row[]
  sectionRows: HostSectionRow[]
  /** Row keys of every occurrence of the desktop's open workspace; a pinned duplicate shows twice. */
  activeRowKeys: ReadonlySet<string>
}

/** The planned rows under `collapsedGroups`, wrapped in host sections. */
export function renderSidebarFeedRows(
  planned: Pick<
    SidebarFeedPlan,
    'plan' | 'workspaceHostOrder' | 'orderedHostOptions' | 'hostScoped' | 'projectWindowScope'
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
  const collapsed = new Set(collapsedGroups)
  const sectionsMayDraw = mayDrawHostSections({ ...view, hostOptions: planned.orderedHostOptions })
  const rows = planned.plan.render(
    planned.hostScoped ? deferHostSectionCollapse(collapsed, sectionsMayDraw) : collapsed
  )
  const sectioned = addHostSectionRows({
    rows,
    hostOptions: planned.orderedHostOptions,
    workspaceHostOrder: planned.workspaceHostOrder,
    workspaceHostScope: view.workspaceHostScope,
    visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
    defaultHostId: view.defaultHostId,
    localHostLabel: view.localHostLabel,
    collapsedHostKeys: collapsed,
    forceCollapseHosts,
    preferProjectGrouping: true,
    getProjectGroupHostIds: planned.plan.getProjectGroupHostIds,
    hostIdOf: planned.plan.occurrencePlan.hostIdOf,
    getProjectIconRepo: planned.plan.getProjectIconRepo
  })
  const sectionRows = planned.hostScoped
    ? scopeHostSectionCollapse({
        rows: sectioned,
        plannedRows: rows,
        collapsedGroups: collapsed,
        defaultHostId: view.defaultHostId
      })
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
  const planned = planSidebarFeedRows(domains, index, catalog, view, ranked, {
    ...extras,
    doneLaneOrder: rankSidebarFeedDoneLane(index, view)
  })
  const { rows, sectionRows } = renderSidebarFeedRows(planned, view, view.collapsedGroups)
  const active = {
    worktreeId: domains.desktop?.desktopActive.worktreeId ?? null,
    hostId: parseExecutionHostId(domains.desktop?.desktopActive.hostId)?.id ?? null
  }
  return {
    visibleWorktrees: planned.visibleWorktrees,
    filterHiddenIdentities: planned.filterHiddenIdentities,
    rows,
    sectionRows,
    activeRowKeys: collectActiveRowKeys(sectionRows, active)
  }
}

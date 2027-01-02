import { parseExecutionHostId } from '../../execution-host/execution-host'
import type { SidebarFeedCatalog } from '../catalog/sidebar-feed-catalog'
import { getVisibleSidebarHostIds, mayDrawHostSections } from '../hosts/host-filtering'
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
  rows: Row[]
  sectionRows: HostSectionRow[]
  /** Row keys of every occurrence of the desktop's open workspace; a pinned duplicate shows twice. */
  activeRowKeys: ReadonlySet<string>
}

type SidebarHostSectionView = Pick<
  SidebarFeedView,
  | 'workspaceHostScope'
  | 'visibleWorkspaceHostIds'
  | 'defaultHostId'
  | 'localHostLabel'
  | 'groupProjectsByHost'
>

/** The planned rows under `collapsedGroups`, wrapped in host sections. */
export function renderSidebarFeedRows(
  planned: Pick<
    SidebarFeedPlan,
    'plan' | 'workspaceHostOrder' | 'orderedHostOptions' | 'hostScoped' | 'projectWindowScope'
  >,
  view: SidebarHostSectionView,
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
  return {
    rows,
    sectionRows: sectionSidebarFeedRows(planned, view, rows, collapsed, forceCollapseHosts)
  }
}

export function sectionSidebarFeedRows(
  planned: Pick<
    SidebarFeedPlan,
    'plan' | 'workspaceHostOrder' | 'orderedHostOptions' | 'hostScoped'
  >,
  view: SidebarHostSectionView,
  rows: SidebarFeedRows['rows'],
  collapsed: ReadonlySet<string>,
  forceCollapseHosts = false
): SidebarFeedRows['sectionRows'] {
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
    preferProjectGrouping: !view.groupProjectsByHost,
    getProjectGroupHostIds: planned.plan.getProjectGroupHostIds,
    hostIdOf: planned.plan.occurrencePlan.hostIdOf,
    getProjectIconRepo: planned.plan.getProjectIconRepo
  })
  const drawsHostSections =
    view.groupProjectsByHost === true && sectioned.some((row) => row.type === 'host-header')
  const visibleRows =
    view.groupProjectsByHost && !drawsHostSections
      ? sectioned.filter(
          (row) => row.type !== 'header' || !planned.plan.isEmptyProjectGroupTwin(row)
        )
      : sectioned
  return planned.hostScoped
    ? scopeHostSectionCollapse({
        rows: visibleRows,
        plannedRows: rows,
        collapsedGroups: collapsed,
        defaultHostId: view.defaultHostId,
        scopeLaneKeys:
          !view.groupProjectsByHost ||
          getVisibleSidebarHostIds(view.visibleWorkspaceHostIds, view.workspaceHostScope) !==
            null ||
          drawsHostSections
      })
    : visibleRows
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
    rows,
    sectionRows,
    activeRowKeys: collectActiveRowKeys(sectionRows, active)
  }
}

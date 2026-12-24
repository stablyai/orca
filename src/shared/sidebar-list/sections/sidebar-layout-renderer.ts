import type { ExecutionHostId, ExecutionHostScope } from '../../execution-host/execution-host'
import { deferHostSectionCollapse, scopeHostSectionCollapse } from '../hosts/host-section-collapse'
import type { SidebarHostSectionLayout } from '../hosts/host-section-layout'
import {
  addHostSectionRows,
  type HostSectionOption,
  type HostSectionRow
} from '../hosts/host-section-rows'
import type { Row } from '../row-types'
import type { SidebarProjectNode } from './sidebar-project-node'

export type SidebarLayoutPlan = {
  render(collapsedGroups: Set<string>): Row[]
  getProjectGroupHostIds?: (groupId: string) => readonly ExecutionHostId[]
  projectNodes: ReadonlyMap<string, SidebarProjectNode>
}

/** Project and host layouts both render from the same planned rows and project-node tree. */
export function renderSidebarLayoutRows(args: {
  plan: SidebarLayoutPlan
  hostLayout: SidebarHostSectionLayout
  hostOptions: readonly HostSectionOption[]
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  defaultHostId: ExecutionHostId
  localHostLabel: string
  collapsedGroups: ReadonlySet<string>
  forceCollapseHosts?: boolean
}): Pick<{ rows: Row[]; sectionRows: HostSectionRow[] }, 'rows' | 'sectionRows'> {
  const collapsed = new Set(args.collapsedGroups)
  const rows = args.plan.render(
    args.hostLayout.hostScoped
      ? deferHostSectionCollapse(collapsed, args.hostLayout.sectionsMayDraw)
      : collapsed
  )
  if (!args.hostLayout.hostScoped) {
    return { rows, sectionRows: rows }
  }
  const sectioned = addHostSectionRows({
    rows,
    hostOptions: args.hostOptions,
    projectNodes: args.plan.projectNodes,
    workspaceHostScope: args.workspaceHostScope,
    visibleWorkspaceHostIds: args.visibleWorkspaceHostIds,
    defaultHostId: args.defaultHostId,
    localHostLabel: args.localHostLabel,
    collapsedHostKeys: collapsed,
    forceCollapseHosts: args.forceCollapseHosts,
    getProjectGroupHostIds: args.plan.getProjectGroupHostIds
  })
  const sectionRows = scopeHostSectionCollapse({
    rows: sectioned,
    plannedRows: rows,
    collapsedGroups: collapsed
  })
  return { rows, sectionRows }
}

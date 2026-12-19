import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import { mayDrawHostSections } from './host-filtering'
import type { HostSectionOption } from './host-section-rows'

export type SidebarHostSectionLayout = {
  /** Project-first is the default; host sections are an explicit host-filter view. */
  mode: 'project' | 'host'
  /** Host-aware collapse keying, ordering and row sectioning apply. */
  hostScoped: boolean
  /** Multiple hosts are visible, so host headers can actually be drawn. */
  sectionsMayDraw: boolean
}

export function isHostScopedView(args: {
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
}): boolean {
  return (
    args.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE || args.visibleWorkspaceHostIds !== null
  )
}

/** Single decision for every sidebar renderer, reveal and shortcut-order path. */
export function resolveSidebarHostSectionLayout(args: {
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  hostOptions: readonly HostSectionOption[]
  /** Project-window lists never section by host. */
  projectWindowScoped?: boolean
}): SidebarHostSectionLayout {
  const hostScoped =
    !args.projectWindowScoped &&
    isHostScopedView({
      workspaceHostScope: args.workspaceHostScope,
      visibleWorkspaceHostIds: args.visibleWorkspaceHostIds
    })
  return {
    mode: hostScoped ? 'host' : 'project',
    hostScoped,
    sectionsMayDraw:
      hostScoped &&
      mayDrawHostSections({
        hostOptions: args.hostOptions,
        workspaceHostScope: args.workspaceHostScope,
        visibleWorkspaceHostIds: args.visibleWorkspaceHostIds
      })
  }
}

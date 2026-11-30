import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import type { HostSectionOption } from './host-section-rows'

type HostSectionScope = {
  hostOptions: readonly HostSectionOption[]
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
}

export function getVisibleSectionHostIds(
  args: Pick<HostSectionScope, 'workspaceHostScope' | 'visibleWorkspaceHostIds'>
): readonly ExecutionHostId[] | null {
  return (
    args.visibleWorkspaceHostIds ??
    (args.workspaceHostScope === ALL_EXECUTION_HOSTS_SCOPE ? null : [args.workspaceHostScope])
  )
}

/** False when addHostSectionRows cannot split rows by host: one host in view, or only one known. */
export function mayDrawHostSections(args: HostSectionScope): boolean {
  const visibleHostIds = getVisibleSectionHostIds(args)
  return (!visibleHostIds || visibleHostIds.length > 1) && args.hostOptions.length > 1
}

import type { ExecutionHostId } from '../execution-host/execution-host'

type MergedHost = { id: ExecutionHostId; mergedIntoHostId?: ExecutionHostId }

/**
 * Host ids that share one section: a merged-away host (a managed server's SSH route, or one Orca
 * Cloud sandbox among several) resolves to the row that stands for it. Null when nothing merges.
 */
export function createHostSectionResolver(
  hosts: readonly MergedHost[]
): ((hostId: ExecutionHostId) => ExecutionHostId) | null {
  const shownById = new Map<ExecutionHostId, ExecutionHostId>()
  for (const host of hosts) {
    if (host.mergedIntoHostId) {
      shownById.set(host.id, host.mergedIntoHostId)
    }
  }
  return shownById.size > 0 ? (hostId) => shownById.get(hostId) ?? hostId : null
}

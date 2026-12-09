import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'

/** SSH and runtime hosts own their own partitions; local owns legacy workspaceSession.
 * Earlier builds split SSH rows between local and ssh:<targetId>, turning unread rows into replace-session deletions (#12723, #12721, #18173). Adopt stranded rows on read and return them to their owner on write. */
export function workspaceSessionPartitionHostId(
  executionHostId: string | null | undefined
): ExecutionHostId {
  return parseExecutionHostId(executionHostId)?.id ?? LOCAL_EXECUTION_HOST_ID
}

// Unresolved remote ownership can spill renderer rows into local as well as the host partition.
export function workspaceSessionPartitionIdsForHost(
  hostId: string | null | undefined
): ExecutionHostId[] {
  const parsed = parseExecutionHostId(hostId)
  return parsed && parsed.id !== LOCAL_EXECUTION_HOST_ID
    ? [LOCAL_EXECUTION_HOST_ID, parsed.id]
    : [LOCAL_EXECUTION_HOST_ID]
}

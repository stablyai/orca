import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'

/** The key a WSL host's workspace is listed by. A folder has no instance id, so its key stands in. */
export function pluginWslHostIdentityKey(
  hostId: ExecutionHostId,
  row: { id: string; instanceId?: string }
): string | undefined {
  const instanceId = parseWorkspaceKey(row.id)?.type === 'folder' ? row.id : row.instanceId
  return worktreeMetaIdentityKey(row.id, { instanceId, hostId })
}

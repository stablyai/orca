import { parseWorkspaceKey, worktreeWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { WorkspaceLineage, WorktreeLineage } from '../lineage-types'

/** The workspace-keyed row that mirrors a worktree→worktree link, so both maps name one parent. */
export function toWorkspaceLineageRow(lineage: WorktreeLineage): WorkspaceLineage {
  return {
    childWorkspaceKey: worktreeWorkspaceKey(lineage.worktreeId),
    childInstanceId: lineage.worktreeInstanceId,
    parentWorkspaceKey: worktreeWorkspaceKey(lineage.parentWorktreeId),
    parentInstanceId: lineage.parentWorktreeInstanceId,
    origin: lineage.origin,
    capture: lineage.capture,
    ...(lineage.taskId ? { taskId: lineage.taskId } : {}),
    ...(lineage.orchestrationRunId ? { orchestrationRunId: lineage.orchestrationRunId } : {}),
    ...(lineage.coordinatorHandle ? { coordinatorHandle: lineage.coordinatorHandle } : {}),
    ...(lineage.createdByTerminalHandle
      ? { createdByTerminalHandle: lineage.createdByTerminalHandle }
      : {}),
    createdAt: lineage.createdAt
  }
}

/**
 * Before hydrate checked folder parents, it could save an inferred worktree parent beside a
 * worktree's folder parent. The folder wins when it was chosen explicitly or the worktree parent
 * has hydrate's stamp; every other pairing stays as saved.
 */
export function folderParentDefeatsInferredParent(
  legacy: WorktreeLineage | undefined,
  row: WorkspaceLineage | undefined
): boolean {
  // Saved worktree rows load unvalidated; a malformed one must not fail the whole load.
  if (
    !row ||
    parseWorkspaceKey(row.parentWorkspaceKey)?.type !== 'folder' ||
    legacy?.capture?.confidence !== 'inferred'
  ) {
    return false
  }
  return (
    row.capture?.confidence === 'explicit' ||
    (legacy.origin === 'orchestration' && legacy.capture.source === 'orchestration-context')
  )
}

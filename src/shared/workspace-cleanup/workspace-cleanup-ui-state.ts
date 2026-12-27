import { parseExecutionHostId } from '../execution-host/execution-host'
import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  type WorkspaceCleanupDismissArgs,
  type WorkspaceCleanupDismissal,
  type WorkspaceCleanupUIState
} from './workspace-cleanup'
import { getWorkspaceCleanupHostIdentity } from './workspace-cleanup-host-identity'

/** Keep fields the incoming state omits (older clients publish dismissals only). */
export function mergeWorkspaceCleanupUIState(
  current: WorkspaceCleanupUIState | undefined,
  incoming: WorkspaceCleanupUIState | undefined
): WorkspaceCleanupUIState | undefined {
  if (!incoming) {
    return current
  }
  return {
    ...current,
    ...incoming
  }
}

/** Shared dismissal reducer used by desktop IPC and the web preload adapter. */
export function applyWorkspaceCleanupDismissArgs(
  current: Record<string, WorkspaceCleanupDismissal> | undefined,
  args: WorkspaceCleanupDismissArgs
): Record<string, WorkspaceCleanupDismissal> {
  const next = { ...current }
  for (const worktreeId of args.removedWorktreeIds ?? []) {
    for (const [identity, dismissal] of Object.entries(next)) {
      if (dismissal.worktreeId === worktreeId) {
        delete next[identity]
      }
    }
  }
  for (const key of args.restoredDismissalKeys ?? []) {
    if (typeof key === 'string') {
      delete next[key]
    }
  }
  for (const dismissal of args.dismissals ?? []) {
    if (
      dismissal &&
      dismissal.classifierVersion === WORKSPACE_CLEANUP_CLASSIFIER_VERSION &&
      typeof dismissal.worktreeId === 'string' &&
      typeof dismissal.fingerprint === 'string' &&
      (dismissal.executionHostId === undefined || parseExecutionHostId(dismissal.executionHostId))
    ) {
      const identity = dismissal.executionHostId
        ? getWorkspaceCleanupHostIdentity(dismissal.executionHostId, dismissal.worktreeId)
        : dismissal.worktreeId
      next[identity] = dismissal
    }
  }
  return next
}

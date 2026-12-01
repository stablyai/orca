import type { ExecutionHostId } from '../../execution-host/execution-host'

export type PreservedBranchCleanup = {
  worktreeId: string
  branchName: string
  expectedHead?: string
  hostId?: ExecutionHostId
  runtimeEnvironmentId?: string
}

export function preservedBranchCleanupScopeKey(
  cleanup: Pick<PreservedBranchCleanup, 'worktreeId' | 'hostId' | 'runtimeEnvironmentId'>
): string {
  return [cleanup.hostId ?? '', cleanup.runtimeEnvironmentId ?? '', cleanup.worktreeId].join('\0')
}

export const MAX_PRESERVED_BRANCH_CLEANUP_TARGETS = 256

export function setBoundedPreservedBranchCleanupTarget<T>(
  targets: Map<string, T>,
  key: string,
  value: T,
  maxEntries = MAX_PRESERVED_BRANCH_CLEANUP_TARGETS
): void {
  targets.delete(key)
  targets.set(key, value)
  while (targets.size > maxEntries) {
    const oldestKey = targets.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    targets.delete(oldestKey)
  }
}

export function preservedBranchCleanupKey(cleanup: PreservedBranchCleanup): string {
  return [
    preservedBranchCleanupScopeKey(cleanup),
    cleanup.branchName,
    cleanup.expectedHead ?? ''
  ].join('\0')
}

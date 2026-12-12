import {
  canonicalExecutionHostId,
  isOwnedSshTargetId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from './execution-host'

export type DefaultWorktreeHostSettings = {
  /** Default execution host pre-selected in the New Worktree sheet; null follows the active workspace. */
  defaultWorktreeHostId?: ExecutionHostId | null
}

/** Validated, canonical host ID for the default worktree host preference; null means Automatic. */
export function normalizeDefaultWorktreeHostId(value: unknown): ExecutionHostId | null {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseRoutableExecutionHostId(value)
  if (!parsed) {
    return null
  }
  if (parsed.kind === 'ssh' && isOwnedSshTargetId(parsed.targetId)) {
    return null
  }
  return canonicalExecutionHostId(parsed.id)
}

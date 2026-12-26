export type WorkingTreeCarryFailureReason =
  | 'base_mismatch'
  | 'target_dirty'
  | 'too_large'
  | 'source_snapshot_failed'
  | 'worktree_unavailable'
  | 'apply_failed'
  | 'partially_applied'

export type WorkingTreeCarryResult =
  /** `omitted`: changed paths this copy cannot carry, such as submodules and nested repositories. */
  | { ok: true; trackedChanges: boolean; untrackedCopied: number; omitted?: string[] }
  | { ok: false; reason: WorkingTreeCarryFailureReason; detail?: string }

const CARRY_FAILURE_REASONS: ReadonlySet<string> = new Set<WorkingTreeCarryFailureReason>([
  'base_mismatch',
  'target_dirty',
  'too_large',
  'source_snapshot_failed',
  'worktree_unavailable',
  'apply_failed',
  'partially_applied'
])

function isCarryFailureReason(value: unknown): value is WorkingTreeCarryFailureReason {
  return typeof value === 'string' && CARRY_FAILURE_REASONS.has(value)
}

// A malformed receipt cannot prove whether the host wrote changes.
export function normalizeWorkingTreeCarryResult(raw: unknown): WorkingTreeCarryResult | null {
  if (typeof raw === 'object' && raw !== null) {
    const record: Record<string, unknown> = { ...raw }
    if (
      record.ok === true &&
      typeof record.trackedChanges === 'boolean' &&
      typeof record.untrackedCopied === 'number' &&
      Number.isSafeInteger(record.untrackedCopied) &&
      record.untrackedCopied >= 0
    ) {
      const omitted = Array.isArray(record.omitted)
        ? record.omitted.filter((path): path is string => typeof path === 'string')
        : []
      return {
        ok: true,
        trackedChanges: record.trackedChanges,
        untrackedCopied: record.untrackedCopied,
        ...(omitted.length > 0 ? { omitted } : {})
      }
    }
    if (record.ok === false && isCarryFailureReason(record.reason)) {
      return {
        ok: false,
        reason: record.reason,
        ...(typeof record.detail === 'string' ? { detail: record.detail } : {})
      }
    }
  }
  return null
}

import { countLooseRefs } from './loose-ref-count'
import {
  REF_MAINTENANCE_CLEAN_COOLDOWN_MS,
  REF_MAINTENANCE_FAILURE_COOLDOWN_MS,
  REF_MAINTENANCE_LOCKED_COOLDOWN_MS,
  REF_MAINTENANCE_PACKED_COOLDOWN_MS,
  RefMaintenanceRepoLocked,
  type PackedRefsLockReporter,
  type RefMaintenanceOutcome,
  type RefMaintenanceSpan,
  type RepoRefMaintenanceTarget
} from './repo-ref-maintenance-policy'

export async function runPackRefsPhase(args: {
  target: RepoRefMaintenanceTarget
  lockGate: PackedRefsLockReporter
  looseRefThreshold: number
  signal: AbortSignal
  span: RefMaintenanceSpan
  canWrite: () => boolean
  now: () => number
  settleRefs: (outcome: RefMaintenanceOutcome, cooldownMs: number) => void
}): Promise<'done' | 'yield'> {
  const { target, lockGate, looseRefThreshold, signal, span, canWrite, now, settleRefs } = args
  const refsDirectory = await target.resolveRefsDirectory(signal)
  if (!canWrite()) {
    return 'yield'
  }
  if (!refsDirectory) {
    settleRefs('unresolved', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
    return 'done'
  }
  const budget = looseRefThreshold + 1
  const before = await countLooseRefs(refsDirectory, budget, signal)
  if (!canWrite()) {
    return 'yield'
  }
  span.setAttribute('git.loose_ref_count', before.count)
  span.setAttribute('git.loose_ref_threshold', looseRefThreshold)
  // A saturated walk stopped early, so `count` is a floor -- never read it as "clean".
  if (!before.saturated && before.count < looseRefThreshold) {
    settleRefs('below_threshold', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
    return 'done'
  }
  const startedAt = now()
  let partial = false
  try {
    // Only admission cancels; pause waits out the rewrite instead of killing the writer.
    await target.packRefs(lockGate, signal, canWrite)
  } catch (error) {
    span.setAttribute('repo.maintenance_error', String(error))
    if (!canWrite()) {
      return 'yield'
    }
    if (error instanceof RefMaintenanceRepoLocked) {
      settleRefs('locked', REF_MAINTENANCE_LOCKED_COOLDOWN_MS)
      return 'done'
    }
    partial = true
  } finally {
    lockGate.setHeld(false)
  }
  span.setAttribute('git.pack_refs_ms', now() - startedAt)
  if (!canWrite()) {
    return 'yield'
  }
  // Judge the remaining backlog: concurrent ref movement may report failure after packing almost everything.
  const after = await countLooseRefs(refsDirectory, budget, signal)
  if (!canWrite()) {
    return 'yield'
  }
  span.setAttribute('git.loose_ref_count_after', after.count)
  if (partial && (after.saturated || after.count >= looseRefThreshold)) {
    settleRefs('failed', REF_MAINTENANCE_FAILURE_COOLDOWN_MS)
    return 'done'
  }
  span.setAttribute('git.pack_refs_partial', partial)
  settleRefs('packed', REF_MAINTENANCE_PACKED_COOLDOWN_MS)
  return 'done'
}

import { BoundedMap } from '../../collections/bounded-map'
import { countLooseRefs } from './loose-ref-count'
import {
  PACK_INDEX_MAINTENANCE_COOLDOWN_MS,
  PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS,
  type PackIndexMaintenanceOutcome
} from './repo-pack-index-maintenance-policy'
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

export class RepoMaintenanceSchedule {
  private readonly refCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })
  private readonly indexCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })

  constructor(private readonly now: () => number) {}

  refDueAt(key: string): number {
    return this.refCooldownUntil.peek(key) ?? 0
  }

  indexDueAt(key: string): number {
    return this.indexCooldownUntil.get(key) ?? 0
  }

  postponeIndex(key: string, cooldownMs: number): void {
    this.indexCooldownUntil.set(key, this.now() + cooldownMs)
  }

  clear(): void {
    this.refCooldownUntil.clear()
    this.indexCooldownUntil.clear()
  }

  settleRefs(
    key: string,
    span: RefMaintenanceSpan,
    outcome: RefMaintenanceOutcome,
    cooldownMs: number
  ): void {
    span.setAttribute('repo.maintenance_outcome', outcome)
    this.refCooldownUntil.set(key, this.now() + cooldownMs)
  }

  async probeOptOut(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<boolean | { error: unknown }> {
    try {
      if (!(await target.isOptedOut?.(signal)) || signal.aborted || !canWrite()) {
        return false
      }
      this.postponeIndex(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      this.settleRefs(target.key, span, 'opted_out', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      return true
    } catch (error) {
      span.setAttribute('repo.maintenance_error', String(error))
      span.setAttribute('repo.maintenance_outcome', 'failed' satisfies RefMaintenanceOutcome)
      return { error }
    }
  }

  async maintain(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<PackIndexMaintenanceOutcome | void> {
    if (!target.maintainPackIndex || this.now() < this.indexDueAt(target.key)) {
      return
    }
    const outcome = await target.maintainPackIndex(signal, span, canWrite)
    if (signal.aborted || outcome === 'deferred') {
      return outcome
    }
    if (outcome !== 'written' && !canWrite()) {
      return 'deferred'
    }
    const cooldown =
      outcome === 'failed' || outcome === 'probe_timed_out'
        ? PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS
        : outcome === 'opted_out' || outcome === 'protected'
          ? REF_MAINTENANCE_CLEAN_COOLDOWN_MS
          : PACK_INDEX_MAINTENANCE_COOLDOWN_MS
    this.postponeIndex(target.key, cooldown)
    return outcome
  }

  async packRefs(
    target: RepoRefMaintenanceTarget,
    lockGate: PackedRefsLockReporter,
    looseRefThreshold: number,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<'done' | 'yield'> {
    const refsDirectory = await target.resolveRefsDirectory(signal)
    if (!canWrite()) {
      return 'yield'
    }
    if (!refsDirectory) {
      this.settleRefs(target.key, span, 'unresolved', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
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
      this.settleRefs(target.key, span, 'below_threshold', REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
      return 'done'
    }
    const startedAt = this.now()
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
        this.settleRefs(target.key, span, 'locked', REF_MAINTENANCE_LOCKED_COOLDOWN_MS)
        return 'done'
      }
      partial = true
    } finally {
      lockGate.setHeld(false)
    }
    span.setAttribute('git.pack_refs_ms', this.now() - startedAt)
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
      this.settleRefs(target.key, span, 'failed', REF_MAINTENANCE_FAILURE_COOLDOWN_MS)
      return 'done'
    }
    span.setAttribute('git.pack_refs_partial', partial)
    this.settleRefs(target.key, span, 'packed', REF_MAINTENANCE_PACKED_COOLDOWN_MS)
    return 'done'
  }
}

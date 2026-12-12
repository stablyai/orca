import { BoundedMap } from '../../collections/bounded-map'
import { countLooseRefs } from './loose-ref-count'
import {
  PACK_INDEX_MAINTENANCE_COOLDOWN_MS,
  PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS,
  PACK_REPACK_COOLDOWN_MS,
  PACK_REPACK_FAILURE_COOLDOWN_MS,
  type PackIndexMaintenanceOutcome,
  type PackRepackMaintenanceOutcome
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
  private readonly repackCooldownUntil = new BoundedMap<string, number>({ maxEntries: 256 })
  // Survives across attempts so an expired standalone repair attempt still retries until confirmed.
  private readonly pendingIndexRepair = new BoundedMap<string, true>({ maxEntries: 256 })

  constructor(private readonly now: () => number) {}

  refDueAt(key: string): number {
    return this.refCooldownUntil.peek(key) ?? 0
  }

  indexDueAt(key: string): number {
    return this.indexCooldownUntil.get(key) ?? 0
  }

  repackDueAt(key: string): number {
    return this.repackCooldownUntil.get(key) ?? 0
  }

  hasPendingIndexRepair(key: string): boolean {
    return this.pendingIndexRepair.has(key)
  }

  dueSnapshot(target: RepoRefMaintenanceTarget): {
    now: number
    refDue: boolean
    repackDue: boolean
    indexDue: boolean
    idleDueAt: number
    nextDueAt: number
  } {
    const now = this.now()
    const refDueAt = this.refDueAt(target.key)
    const repackDueAt = target.repackPacks ? this.repackDueAt(target.key) : refDueAt
    const idleDueAt = Math.min(refDueAt, repackDueAt)
    const indexDueAt = target.maintainPackIndex ? this.indexDueAt(target.key) : idleDueAt
    return {
      now,
      refDue: now >= refDueAt,
      repackDue: Boolean(target.repackPacks) && now >= repackDueAt,
      indexDue: Boolean(target.maintainPackIndex) && now >= indexDueAt,
      idleDueAt,
      nextDueAt: Math.min(idleDueAt, indexDueAt)
    }
  }

  postponeIndex(key: string, cooldownMs: number): void {
    const nextUntil = this.now() + cooldownMs
    const existingUntil = this.indexCooldownUntil.get(key) ?? 0
    this.indexCooldownUntil.set(key, Math.max(existingUntil, nextUntil))
  }

  postponeRepack(key: string, cooldownMs: number): void {
    const nextUntil = this.now() + cooldownMs
    const existingUntil = this.repackCooldownUntil.get(key) ?? 0
    this.repackCooldownUntil.set(key, Math.max(existingUntil, nextUntil))
  }

  clear(): void {
    this.refCooldownUntil.clear()
    this.indexCooldownUntil.clear()
    this.repackCooldownUntil.clear()
    this.pendingIndexRepair.clear()
  }

  settleRefs(
    key: string,
    span: RefMaintenanceSpan,
    outcome: RefMaintenanceOutcome,
    cooldownMs: number
  ): void {
    span.setAttribute('repo.maintenance_outcome', outcome)
    const nextUntil = this.now() + cooldownMs
    const existingUntil = this.refCooldownUntil.peek(key) ?? 0
    this.refCooldownUntil.set(key, Math.max(existingUntil, nextUntil))
  }

  settleDeadline(
    key: string,
    target: RepoRefMaintenanceTarget,
    span: RefMaintenanceSpan,
    duringRepack: boolean
  ): void {
    if (duringRepack && target.repackPacks && this.now() >= this.repackDueAt(key)) {
      this.postponeRepack(key, PACK_REPACK_FAILURE_COOLDOWN_MS)
    }
    this.settleRefs(key, span, 'timed_out', REF_MAINTENANCE_FAILURE_COOLDOWN_MS)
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
      this.postponeRepack(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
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
    if (outcome === 'written' || outcome === 'opted_out' || outcome === 'protected') {
      this.pendingIndexRepair.delete(target.key)
    }
    this.postponeIndex(target.key, cooldown)
    return outcome
  }

  async repackPacks(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean
  ): Promise<PackRepackMaintenanceOutcome | void> {
    if (!target.repackPacks || this.now() < this.repackDueAt(target.key)) {
      return
    }
    const outcome = await target.repackPacks(signal, span, canWrite)
    // Preserve failure and no-progress cooldowns even if superseded or activity began after the writer launched.
    if (outcome === 'failed' || outcome === 'no_progress' || outcome === 'probe_timed_out') {
      this.postponeRepack(target.key, PACK_REPACK_FAILURE_COOLDOWN_MS)
      return outcome
    }
    if (outcome === 'repacked') {
      this.postponeRepack(target.key, PACK_REPACK_COOLDOWN_MS)
      // Geometric maintenance wrote (and repaired for promisor repos) MIDX when enabled.
      this.postponeIndex(target.key, PACK_INDEX_MAINTENANCE_COOLDOWN_MS)
      return outcome
    }
    if (outcome === 'repacked_unindexed') {
      this.postponeRepack(target.key, PACK_REPACK_COOLDOWN_MS)
      // Clear any earlier MIDX success cooldown and persist pending repair across attempts.
      this.indexCooldownUntil.delete(target.key)
      this.pendingIndexRepair.set(target.key, true)
      return outcome
    }
    if (signal.aborted || outcome === 'deferred' || !canWrite()) {
      return 'deferred'
    }
    this.postponeRepack(target.key, REF_MAINTENANCE_CLEAN_COOLDOWN_MS)
    return outcome
  }

  async runPackPhases(
    target: RepoRefMaintenanceTarget,
    signal: AbortSignal,
    span: RefMaintenanceSpan,
    canWrite: () => boolean,
    canWritePackIndex: () => boolean
  ): Promise<
    | { yielded: true; duringRepack: boolean; repackDeferred: boolean; needsIndexRetry: boolean }
    | {
        yielded: false
        repackOutcome: PackRepackMaintenanceOutcome | void
        indexOutcome: PackIndexMaintenanceOutcome | void
        needsIndexRetry: boolean
        nonRefOutcome: RefMaintenanceOutcome
      }
  > {
    const hasPendingRepair = (): boolean => this.pendingIndexRepair.has(target.key)
    const repackYield = (outcome: PackRepackMaintenanceOutcome | void) => ({
      yielded: true as const,
      duringRepack: outcome !== 'deferred' && outcome !== 'repacked_unindexed',
      repackDeferred: outcome === 'deferred',
      needsIndexRetry: hasPendingRepair()
    })
    const indexYield = (repackDeferred: boolean) => ({
      yielded: true as const,
      duringRepack: false,
      repackDeferred,
      needsIndexRetry: hasPendingRepair()
    })
    let repackOutcome = canWrite()
      ? await this.repackPacks(target, signal, span, canWrite)
      : undefined
    if (signal.aborted || (repackOutcome === 'deferred' && !canWritePackIndex())) {
      return repackYield(repackOutcome)
    }
    let indexOutcome = await this.maintain(target, signal, span, canWritePackIndex)
    if (indexOutcome === 'deferred' || signal.aborted) {
      return indexYield(repackOutcome === 'deferred')
    }
    if (repackOutcome === undefined && canWrite()) {
      repackOutcome = await this.repackPacks(target, signal, span, canWrite)
      if (repackOutcome === 'deferred' || signal.aborted) {
        return repackYield(repackOutcome)
      }
      if (repackOutcome === 'repacked_unindexed') {
        indexOutcome = await this.maintain(target, signal, span, canWritePackIndex)
        if (indexOutcome === 'deferred' || signal.aborted) {
          return indexYield(false)
        }
      }
    }
    const needsIndexRetry = hasPendingRepair()
    const nonRefOutcome: RefMaintenanceOutcome =
      repackOutcome === 'repacked' || repackOutcome === 'repacked_unindexed'
        ? 'repacked'
        : indexOutcome !== undefined
          ? 'index_only'
          : 'repack_checked'
    return { yielded: false, repackOutcome, indexOutcome, needsIndexRetry, nonRefOutcome }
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

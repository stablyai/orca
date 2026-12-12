import { PackedRefsLockGate } from './packed-refs-lock-gate'
import { RepoMaintenanceSchedule } from './repo-maintenance-schedule'
import {
  LOOSE_REF_PACK_THRESHOLD,
  REF_MAINTENANCE_LIMITS,
  type TrackedRepo,
  REF_MAINTENANCE_ATTEMPT_DEADLINE_MS,
  REF_MAINTENANCE_QUIET_PERIOD_MS,
  PACKED_REFS_LOCK_WAIT_MS,
  RefMaintenanceInterrupted,
  type RefMaintenanceOutcome,
  type RefMaintenanceSpan,
  type RepoRefMaintenanceOptions,
  type RepoRefMaintenanceTarget
} from './repo-ref-maintenance-policy'

const noopSpan: RefMaintenanceSpan = { setAttribute: () => {} }

export class RepoRefMaintenance {
  private readonly tracked = new Map<string, TrackedRepo>()
  private readonly phases: RepoMaintenanceSchedule
  private readonly now: () => number
  private readonly isAppBusy: () => boolean
  private readonly isAppPackIndexBusy: () => boolean
  private readonly observe: NonNullable<RepoRefMaintenanceOptions['observe']>
  private readonly quietPeriodMs: number
  private readonly looseRefThreshold: number
  private readonly onError: (error: unknown) => void
  // One app-wide pack avoids starving foreground Git; keep its slot until interrupted work has stopped.
  private inFlight: Promise<void> | null = null
  private inFlightAbort: AbortController | null = null
  private inFlightTracked: TrackedRepo | null = null
  private readonly lockGate = new PackedRefsLockGate()
  // Overlapping ref operations share the pause; only the last release reopens maintenance.
  private suspensions = 0
  private lastAttempt: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(options: RepoRefMaintenanceOptions = {}) {
    this.now = options.now ?? Date.now
    this.phases = new RepoMaintenanceSchedule(this.now)
    this.isAppBusy = options.isBusy ?? (() => false)
    this.isAppPackIndexBusy = options.isPackIndexBusy ?? this.isAppBusy
    this.observe = options.observe ?? ((attempt) => attempt(noopSpan))
    this.quietPeriodMs = options.quietPeriodMs ?? REF_MAINTENANCE_QUIET_PERIOD_MS
    this.looseRefThreshold = options.looseRefThreshold ?? LOOSE_REF_PACK_THRESHOLD
    this.onError = options.onError ?? (() => {})
  }

  /** Keep an elapsed opportunity; actual activity is checked again before admission. */
  arm(target: RepoRefMaintenanceTarget): void {
    if (this.disposed) {
      return
    }
    // Invalidation survives eviction of the replacement quiet-period timer.
    if (this.inFlightTracked?.target.key === target.key) {
      this.inFlightTracked.superseded = true
    }
    const existing = this.tracked.get(target.key)
    if (existing && !existing.superseded && !existing.cooldownParked) {
      existing.target = target
      this.tracked.delete(target.key)
      this.tracked.set(target.key, existing)
      return
    }
    clearTimeout(existing?.timer ?? undefined)
    const tracked: TrackedRepo = { target, timer: null, deferrals: existing?.deferrals ?? 0 }
    this.tracked.delete(target.key)
    while (this.tracked.size >= REF_MAINTENANCE_LIMITS.trackedRepos) {
      const oldest = this.tracked.keys().next()
      if (oldest.done) {
        break
      }
      clearTimeout(this.tracked.get(oldest.value)?.timer ?? undefined)
      this.tracked.delete(oldest.value)
    }
    this.tracked.set(target.key, tracked)
    this.schedule(target.key, tracked)
  }

  /** Resolves once the attempt started by the most recent timer has settled. */
  whenAttemptSettled(): Promise<void> {
    return this.lastAttempt
  }

  /** Wait out the short rewrite instead of killing the pack: concurrent ref edits succeed during pruning,
   * while killing can strand packed-refs.lock (observed roughly one in five kills). */
  awaitPackedRefsLockRelease(): Promise<void> {
    return this.lockGate.whenReleased(PACKED_REFS_LOCK_WAIT_MS)
  }

  /** User ref work proves app-wide activity; postpone all armed repos without resolving individual targets. */
  postponeAll(): void {
    if (this.disposed) {
      return
    }
    for (const [key, tracked] of this.tracked) {
      clearTimeout(tracked.timer ?? undefined)
      tracked.deferrals = 0
      this.schedule(key, tracked)
    }
  }

  /** Block new attempts until release and await any packed-refs rewrite; ongoing pruning can finish concurrently. */
  async pause(_reason: string): Promise<() => void> {
    this.suspensions += 1
    await this.awaitPackedRefsLockRelease().catch(() => {})
    let released = false
    return () => {
      if (!released) {
        released = true
        this.suspensions -= 1
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.inFlightAbort?.abort(new RefMaintenanceInterrupted('disposed'))
    for (const tracked of this.tracked.values()) {
      clearTimeout(tracked.timer ?? undefined)
    }
    this.tracked.clear()
    this.phases.clear()
  }

  private isBusy(tracked: TrackedRepo): boolean {
    return tracked.superseded || this.isAppBusy() || (tracked.target.isBusy?.() ?? false)
  }

  private isPackIndexBusy(tracked: TrackedRepo): boolean {
    return tracked.superseded || this.isAppPackIndexBusy() || (tracked.target.isBusy?.() ?? false)
  }

  private schedule(key: string, tracked: TrackedRepo, delayMs = this.quietPeriodMs): void {
    const timer = setTimeout(() => {
      tracked.timer = null
      this.lastAttempt = this.attempt(key).catch((error) => this.onError(error))
    }, delayMs)
    // Never hold the process open for maintenance.
    timer.unref?.()
    tracked.timer = timer
  }

  /** Activity retains debt; failed probes still retire at the existing shared budget. */
  private defer(
    key: string,
    tracked: TrackedRepo,
    cause: 'activity' | 'probe_failure' | 'waiting'
  ): void {
    // Do not overwrite a fresher arm from a fetch that landed during the probe.
    if (this.disposed || tracked.superseded || this.tracked.has(key)) {
      return
    }
    if (cause === 'probe_failure' && tracked.deferrals >= REF_MAINTENANCE_LIMITS.deferrals) {
      return
    }
    if (cause !== 'waiting') {
      tracked.deferrals = Math.min(tracked.deferrals + 1, REF_MAINTENANCE_LIMITS.deferrals)
    }
    this.tracked.set(key, tracked)
    const multiplier = Math.min(2 ** tracked.deferrals, REF_MAINTENANCE_LIMITS.backoffMultiplier)
    this.schedule(key, tracked, this.quietPeriodMs * multiplier)
  }

  private async attempt(key: string): Promise<void> {
    const tracked = this.tracked.get(key)
    if (!tracked || this.disposed) {
      return
    }
    this.tracked.delete(key)
    const due = this.phases.dueSnapshot(tracked.target)
    if (due.now < due.nextDueAt) {
      this.rearmAt(key, tracked, due.nextDueAt - due.now)
      return
    }
    if (this.inFlight !== null) {
      this.defer(key, tracked, 'waiting')
      return
    }
    const canRunIdle =
      (due.refDue || due.repackDue) && this.suspensions === 0 && !this.isBusy(tracked)
    const canRunIndex = due.indexDue && this.suspensions === 0 && !this.isPackIndexBusy(tracked)
    if (!canRunIdle && !canRunIndex) {
      this.defer(key, tracked, 'activity')
      return
    }
    const abort = new AbortController()
    const deadline = setTimeout(
      () => abort.abort(new RefMaintenanceInterrupted('attempt deadline', true)),
      REF_MAINTENANCE_ATTEMPT_DEADLINE_MS
    )
    deadline.unref?.()
    this.inFlightTracked = tracked
    const run = this.observe((span) => this.packIfNeeded(key, tracked, span, abort.signal))
    this.inFlight = run
    this.inFlightAbort = abort
    try {
      await run
    } finally {
      clearTimeout(deadline)
      if (this.inFlight === run) {
        this.inFlight = null
        this.inFlightAbort = null
        this.inFlightTracked = null
      }
    }
  }

  private async packIfNeeded(
    key: string,
    tracked: TrackedRepo,
    span: RefMaintenanceSpan,
    signal: AbortSignal
  ): Promise<void> {
    span.setAttribute('repo.maintenance_key', key)
    const canWrite = () => !signal.aborted && this.suspensions === 0 && !this.isBusy(tracked)
    const canWritePackIndex = () =>
      !signal.aborted && this.suspensions === 0 && !this.isPackIndexBusy(tracked)
    const canWriteAny = () => {
      const due = this.phases.dueSnapshot(tracked.target)
      return (canWrite() && (due.refDue || due.repackDue)) || (due.indexDue && canWritePackIndex())
    }
    // Probes are cancellable; admitted index, repack, and ref writers finish before releasing the slot.
    const optedOut = await this.phases.probeOptOut(tracked.target, signal, span, canWriteAny)
    if (signal.aborted) {
      return this.yieldTo(key, tracked, span, signal)
    }
    if (typeof optedOut === 'object') {
      this.defer(key, tracked, 'probe_failure')
      throw optedOut.error
    }
    if (optedOut) {
      return
    }
    if (!canWriteAny()) {
      return this.yieldTo(key, tracked, span, signal)
    }
    const packResult = await this.phases.runPackPhases(
      tracked.target,
      signal,
      span,
      canWrite,
      canWritePackIndex
    )
    if (packResult.yielded) {
      return this.yieldTo(key, tracked, span, signal, packResult)
    }
    const { repackOutcome, indexOutcome, needsIndexRetry, nonRefOutcome } = packResult
    const retryFailedIndex =
      needsIndexRetry || indexOutcome === 'failed' || indexOutcome === 'probe_timed_out'
    const due = this.phases.dueSnapshot(tracked.target)
    if (!due.refDue) {
      span.setAttribute('repo.maintenance_outcome', nonRefOutcome)
      if (repackOutcome === 'deferred' || (due.repackDue && !canWrite())) {
        return this.defer(key, tracked, 'activity')
      }
      const fallbackAt = due.repackDue ? this.phases.refDueAt(key) : due.idleDueAt
      return this.rearmAt(
        key,
        tracked,
        Math.max(0, (retryFailedIndex ? due.nextDueAt : fallbackAt) - due.now)
      )
    }
    const packYield = {
      duringRepack: false,
      repackDeferred: repackOutcome === 'deferred',
      needsIndexRetry: retryFailedIndex
    }
    if (!canWrite()) {
      const ranPack = indexOutcome !== undefined || repackOutcome !== undefined
      if (ranPack && this.suspensions === 0 && !signal.aborted && !tracked.superseded) {
        span.setAttribute('repo.maintenance_outcome', nonRefOutcome)
        return this.defer(key, tracked, 'activity')
      }
      return this.yieldTo(key, tracked, span, signal, packYield)
    }
    const refResult = await this.phases.packRefs(
      tracked.target,
      this.lockGate,
      this.looseRefThreshold,
      signal,
      span,
      canWrite
    )
    if (refResult === 'yield') {
      return this.yieldTo(key, tracked, span, signal, packYield)
    }
    if (repackOutcome === 'deferred') {
      this.defer(key, tracked, 'activity')
    } else if (retryFailedIndex) {
      this.rearmAt(key, tracked, Math.max(0, this.phases.indexDueAt(key) - this.now()))
    }
  }

  private rearmAt(key: string, tracked: TrackedRepo, delayMs: number): void {
    if (!this.disposed && !this.tracked.has(key)) {
      tracked.cooldownParked = true
      this.tracked.set(key, tracked)
      this.schedule(key, tracked, delayMs)
    }
  }

  /** Retry ineligible work; back off only for activity or deadlines. */
  private yieldTo(
    key: string,
    tracked: TrackedRepo,
    span: RefMaintenanceSpan,
    signal: AbortSignal,
    packYield?: { duringRepack: boolean; repackDeferred: boolean; needsIndexRetry: boolean }
  ): void {
    if (!signal.aborted || tracked.superseded) {
      span.setAttribute('repo.maintenance_outcome', 'deferred' satisfies RefMaintenanceOutcome)
      return this.defer(key, tracked, 'activity')
    }
    if (signal.reason instanceof RefMaintenanceInterrupted && signal.reason.deadline) {
      this.phases.settleDeadline(key, tracked.target, span, Boolean(packYield?.duringRepack))
      const retry = Boolean(packYield?.needsIndexRetry || this.phases.hasPendingIndexRepair(key))
      const repackStillDue = this.phases.dueSnapshot(tracked.target).repackDue
      const delay = retry ? this.phases.indexDueAt(key) - this.now() : 0
      if (delay > 0) {
        this.rearmAt(key, tracked, delay)
      } else if (retry || packYield?.repackDeferred || repackStillDue) {
        this.defer(key, tracked, 'activity')
      }
      return
    }
    span.setAttribute('repo.maintenance_outcome', 'interrupted' satisfies RefMaintenanceOutcome)
    this.defer(key, tracked, 'waiting')
  }
}

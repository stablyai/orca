import type {
  PredictiveEchoEngineOptions,
  PredictiveEchoMode,
  PredictiveEchoOverlayState,
  PredictiveEchoStyle,
  PredictiveInputEvent,
  TerminalGridSnapshot
} from './contracts'
import {
  buildPredictionOp,
  createHiddenOverlay,
  evaluateEpochConfirmation,
  resolveEarliestDeadlineAt,
  stampPendingInputAck
} from './epoch-promotion'
import {
  captureContextRows,
  captureIdleAnchor,
  hasValidGridCoords,
  matchesIdleAnchor,
  matchesPendingBaseline,
  matchesUnchangedRow,
  resolveReconcileTarget,
  type ActiveRowState,
  type IdleAnchor
} from './grid-anchor'
import {
  DEFAULT_EXCLUDED_PROGRAMS,
  MAX_PENDING_OPS,
  buildExcludedProgramSet,
  classifyPredictiveInput,
  isExcludedPredictiveEchoProgram
} from './policy'
import {
  applyRowOp,
  captureRowBaseline,
  createRowSimState,
  simulateRowOps,
  type PredictionOp
} from './row-ops'
import {
  findFirstMatchingOpPrefix,
  transitionHiddenOverlay,
  transitionVisibleOverlay
} from './row-reconcile'
import { AdaptiveRttGate } from './rtt-gate'

const DEFAULT_EXCLUDED_PROGRAM_SET = buildExcludedProgramSet(DEFAULT_EXCLUDED_PROGRAMS)

/**
 * Stateful predictive local echo coordinator shared across desktop, web, and mobile terminals.
 * Tracks tentative/confirmed epochs, adaptive RTT gating, and incremental row simulation with
 * zero internal timers; callers arm a single one-shot timer only when `getNextDeadlineAt() !== null`.
 */
export class PredictiveEchoEngine {
  private mode: PredictiveEchoMode
  private style: PredictiveEchoStyle
  private readonly rttGate: AdaptiveRttGate
  private readonly excludedPrograms: ReadonlySet<string>
  private foregroundExcluded = false
  private predictionEpoch = 1
  private confirmedEpoch = 0
  private confirmedContextRows: readonly string[] | null = null
  private lastConfirmedAnchor: IdleAnchor | null = null
  private active: ActiveRowState | null = null
  private pendingOps: PredictionOp[] = []
  private viewportPinned = true
  private overlay: PredictiveEchoOverlayState

  constructor(options: PredictiveEchoEngineOptions = {}) {
    this.mode = options.mode ?? 'auto'
    this.style = options.style ?? 'underline'
    this.rttGate = new AdaptiveRttGate(options)
    this.excludedPrograms = options.excludePrograms
      ? buildExcludedProgramSet(options.excludePrograms)
      : DEFAULT_EXCLUDED_PROGRAM_SET
    this.overlay = createHiddenOverlay(this.style)
  }

  getOverlayState = (): PredictiveEchoOverlayState => this.overlay
  getSmoothedRttMs = (): number | null => this.rttGate.getSmoothedRttMs()
  isAdaptiveActive = (): boolean => this.rttGate.isActive()
  hasPendingPredictions = (): boolean => this.pendingOps.length > 0
  recordRttSample(sampleMs: number): void {
    const wasActive = this.rttGate.isActive()
    this.rttGate.recordSample(sampleMs)
    if (this.rttGate.isActive() !== wasActive) {
      this.recomputeOverlay()
    }
  }

  /** Earliest effective expiry timestamp across pending ops, or null when idle. */
  getNextDeadlineAt(): number | null {
    return resolveEarliestDeadlineAt(this.pendingOps, this.rttGate.getSmoothedRttMs())
  }

  setMode(mode: PredictiveEchoMode): PredictiveEchoOverlayState {
    if (this.mode === mode) {
      return this.overlay
    }
    this.mode = mode
    if (mode === 'off') {
      return this.invalidateConfidence()
    }
    this.recomputeOverlay()
    return this.overlay
  }

  setStyle(style: PredictiveEchoStyle): PredictiveEchoOverlayState {
    if (this.style === style) {
      return this.overlay
    }
    this.style = style
    this.recomputeOverlay()
    return this.overlay
  }

  setForegroundProgram(processName: string | null | undefined): PredictiveEchoOverlayState {
    const excluded = isExcludedPredictiveEchoProgram(processName, this.excludedPrograms)
    if (excluded === this.foregroundExcluded) {
      return this.overlay
    }
    this.foregroundExcluded = excluded
    return excluded ? this.invalidateConfidence() : this.overlay
  }

  /** Record host PTY-write settlement for sequenced input to tighten expiry on non-echoing apps. */
  noteInputAck(appliedSeq: number, now: number): PredictiveEchoOverlayState {
    stampPendingInputAck(this.pendingOps, appliedSeq, now)
    return this.overlay
  }

  reset(): PredictiveEchoOverlayState {
    this.viewportPinned = true
    return this.invalidateConfidence()
  }

  onUserInput(event: PredictiveInputEvent, grid: TerminalGridSnapshot): PredictiveEchoOverlayState {
    if (this.mode === 'off' || this.foregroundExcluded || !Number.isFinite(event.now)) {
      return this.overlay
    }
    const deadline = this.getNextDeadlineAt()
    if (deadline !== null && event.now >= deadline) {
      this.invalidateConfidence()
    }
    this.viewportPinned = grid.viewportY === grid.baseY
    const classified = classifyPredictiveInput(event.data)
    if (
      classified.kind === 'boundary' ||
      !hasValidGridCoords(grid) ||
      !this.viewportPinned ||
      this.pendingOps.length >= MAX_PENDING_OPS
    ) {
      return this.invalidateConfidence()
    }
    if (!this.active) {
      this.verifyIdleAnchor(grid)
      const isArrow = classified.kind === 'cursor-left' || classified.kind === 'cursor-right'
      if (isArrow && this.confirmedEpoch !== this.predictionEpoch) {
        return this.invalidateConfidence()
      }
      const baseline = captureRowBaseline(grid)
      const contextRows = baseline ? captureContextRows(grid) : null
      if (!baseline || !contextRows) {
        return this.invalidateConfidence()
      }
      this.active = { baseline, baseY: grid.baseY, sim: createRowSimState(baseline), contextRows }
    } else if (!matchesPendingBaseline(grid, this.active, this.ctx())) {
      return this.invalidateConfidence()
    }

    const op = buildPredictionOp(classified, event, this.predictionEpoch)
    if (!op || !applyRowOp(this.active.sim, op, this.active.baseline.cols)) {
      return this.invalidateConfidence()
    }
    this.pendingOps.push(op)
    this.recomputeOverlay()
    return this.overlay
  }

  /** Reconcile predictions against xterm's authoritative buffer after output parses. */
  reconcile(grid: TerminalGridSnapshot, now: number): PredictiveEchoOverlayState {
    if (
      this.pendingOps.length === 0 ||
      this.mode === 'off' ||
      this.foregroundExcluded ||
      !Number.isFinite(now)
    ) {
      return this.overlay
    }
    const deadline = this.getNextDeadlineAt()
    if (!this.active || (deadline !== null && now >= deadline)) {
      return this.invalidateConfidence()
    }
    const target = resolveReconcileTarget(grid, this.active)
    if (!target) {
      return this.invalidateConfidence()
    }
    // Check unchanged baseline first so net-zero pending ops cannot self-confirm on silent prompts.
    if (
      target.sameAbsoluteRow &&
      matchesUnchangedRow(grid, this.active, target.liveLine, this.ctx())
    ) {
      return this.expireStale(now, grid)
    }
    this.viewportPinned = grid.viewportY === grid.baseY
    const matched = findFirstMatchingOpPrefix(
      this.active.baseline,
      this.pendingOps,
      target.liveLine,
      grid.cursorX
    )
    if (matched > 0) {
      this.commitConfirmedPrefix(matched, grid, now)
      return this.overlay
    }
    return this.invalidateConfidence()
  }

  expireStale(now: number, grid?: TerminalGridSnapshot): PredictiveEchoOverlayState {
    if (!Number.isFinite(now)) {
      return this.overlay
    }
    const wasPinned = this.viewportPinned
    if (grid) {
      this.viewportPinned = grid.viewportY === grid.baseY
    }
    const deadline = this.getNextDeadlineAt()
    if (deadline !== null && now >= deadline) {
      return this.invalidateConfidence()
    }
    if (!this.viewportPinned || this.viewportPinned !== wasPinned) {
      this.recomputeOverlay()
    }
    return this.overlay
  }

  private commitConfirmedPrefix(
    matchedCount: number,
    grid: TerminalGridSnapshot,
    now: number
  ): void {
    const last = this.pendingOps[matchedCount - 1]
    if (!last || !this.active) {
      return
    }
    this.rttGate.recordSample(now - last.createdAt)
    const verdict = evaluateEpochConfirmation(
      grid,
      this.active,
      this.pendingOps,
      matchedCount,
      last.epoch,
      this.predictionEpoch,
      this.confirmedEpoch,
      this.confirmedContextRows
    )
    if (verdict.kind === 'invalidate') {
      this.invalidateConfidence()
      return
    }
    if (verdict.kind === 'promoted') {
      this.confirmedEpoch = verdict.epoch
      this.confirmedContextRows = verdict.contextRows
    }
    this.pendingOps = this.pendingOps.slice(matchedCount)
    if (this.pendingOps.length === 0) {
      this.active = null
      const confirmed = this.confirmedEpoch === this.predictionEpoch
      this.lastConfirmedAnchor =
        confirmed && this.confirmedContextRows
          ? captureIdleAnchor(grid, this.confirmedContextRows)
          : null
      if (confirmed && !this.lastConfirmedAnchor) {
        this.invalidateConfidence()
      } else {
        this.overlay = transitionHiddenOverlay(this.overlay, this.style)
      }
      return
    }
    this.lastConfirmedAnchor = null
    const baseline = captureRowBaseline(grid)
    const sim = baseline ? simulateRowOps(baseline, this.pendingOps) : null
    if (!baseline || !sim) {
      this.invalidateConfidence()
      return
    }
    this.active = { baseline, baseY: grid.baseY, sim, contextRows: this.active.contextRows }
    this.recomputeOverlay()
  }

  private ctx = (): readonly string[] | null =>
    this.confirmedEpoch === this.predictionEpoch ? this.confirmedContextRows : null

  private verifyIdleAnchor(grid: TerminalGridSnapshot): void {
    if (
      this.confirmedEpoch === this.predictionEpoch &&
      (!this.lastConfirmedAnchor || !matchesIdleAnchor(grid, this.lastConfirmedAnchor))
    ) {
      this.invalidateConfidence()
    }
  }

  private invalidateConfidence(): PredictiveEchoOverlayState {
    this.pendingOps = []
    this.active = null
    this.confirmedContextRows = null
    this.lastConfirmedAnchor = null
    this.predictionEpoch += 1
    this.overlay = transitionHiddenOverlay(this.overlay, this.style)
    return this.overlay
  }

  private recomputeOverlay(): void {
    const active = this.active
    const show =
      active !== null &&
      this.viewportPinned &&
      this.mode !== 'off' &&
      !this.foregroundExcluded &&
      (this.mode === 'always' || this.rttGate.isActive()) &&
      this.confirmedEpoch === this.predictionEpoch &&
      this.pendingOps.length > 0
    this.overlay = show
      ? transitionVisibleOverlay(this.overlay, this.style, active.baseline, active.sim)
      : transitionHiddenOverlay(this.overlay, this.style)
  }
}

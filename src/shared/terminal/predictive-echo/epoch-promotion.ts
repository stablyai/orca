import type {
  PredictiveEchoOverlayState,
  PredictiveEchoStyle,
  PredictiveInputEvent,
  TerminalGridSnapshot
} from './contracts'
import {
  computeAckGraceMs,
  computePredictionExpiryMs,
  type ClassifiedPredictiveInput
} from './policy'
import { applyRowOp, createRowSimState, type PredictionOp, type RowBaseline } from './row-ops'
import { matchesContextRows } from './grid-anchor'

function canPromoteChar(char: string): boolean {
  return char.length === 1 && char !== '*' && char !== '#' && char !== ' '
}

/** Require at least one unmasked character inserted by `ops[0..matchedCount)` to survive all edits. */
export function hasPromotableSurvivingEdit(
  baseline: RowBaseline,
  ops: readonly PredictionOp[],
  matchedCount: number
): boolean {
  const state = createRowSimState(baseline)
  let promotableCols = new Set<number>()
  for (let i = 0; i < matchedCount; i += 1) {
    const op = ops[i]
    if (!op) {
      return false
    }
    const cursorBefore = state.cursorCol
    if (!applyRowOp(state, op, baseline.cols)) {
      return false
    }
    if (op.kind === 'insert') {
      const next = new Set<number>()
      for (const col of promotableCols) {
        const shifted = col >= cursorBefore ? col + 1 : col
        if (shifted < baseline.segLimit) {
          next.add(shifted)
        }
      }
      if (canPromoteChar(op.char)) {
        next.add(cursorBefore)
      }
      promotableCols = next
    } else if (op.kind === 'backspace') {
      const deleted = cursorBefore - 1
      const next = new Set<number>()
      for (const col of promotableCols) {
        if (col !== deleted) {
          next.add(col > deleted ? col - 1 : col)
        }
      }
      promotableCols = next
    }
  }
  return promotableCols.size > 0
}

export type EpochConfirmationResult =
  | { readonly kind: 'invalidate' }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'promoted'; readonly epoch: number; readonly contextRows: readonly string[] }

/** Promote a tentative epoch on a surviving unmasked insert when context stayed intact, or re-verify confirmed context. */
export function evaluateEpochConfirmation(
  grid: TerminalGridSnapshot,
  baseline: RowBaseline,
  baselineContextRows: readonly string[],
  ops: readonly PredictionOp[],
  matchedCount: number,
  lastEpoch: number,
  predictionEpoch: number,
  confirmedEpoch: number,
  confirmedContextRows: readonly string[] | null
): EpochConfirmationResult {
  if (lastEpoch > confirmedEpoch && hasPromotableSurvivingEdit(baseline, ops, matchedCount)) {
    return matchesContextRows(grid, baselineContextRows)
      ? { kind: 'promoted', epoch: lastEpoch, contextRows: baselineContextRows }
      : { kind: 'invalidate' }
  }
  if (confirmedEpoch === predictionEpoch) {
    return confirmedContextRows && matchesContextRows(grid, confirmedContextRows)
      ? { kind: 'unchanged' }
      : { kind: 'invalidate' }
  }
  return { kind: 'unchanged' }
}

export function buildPredictionOp(
  classified: ClassifiedPredictiveInput,
  event: PredictiveInputEvent,
  epoch: number
): PredictionOp | null {
  if (classified.kind === 'boundary') {
    return null
  }
  const inputSeq =
    typeof event.inputSeq === 'number' && Number.isFinite(event.inputSeq) && event.inputSeq > 0
      ? event.inputSeq
      : null
  return {
    epoch,
    inputSeq,
    createdAt: event.now,
    kind: classified.kind === 'printable' ? 'insert' : classified.kind,
    char: classified.kind === 'printable' ? classified.char : '',
    ackedAt: null
  }
}

export function resolveEarliestDeadlineAt(
  ops: readonly PredictionOp[],
  srttMs: number | null
): number | null {
  if (ops.length === 0) {
    return null
  }
  const expiryWindow = computePredictionExpiryMs(srttMs)
  const ackWindow = computeAckGraceMs(srttMs)
  let earliest = Number.POSITIVE_INFINITY
  for (const op of ops) {
    const expiry = op.createdAt + expiryWindow
    const effective = op.ackedAt === null ? expiry : Math.min(expiry, op.ackedAt + ackWindow)
    if (effective < earliest) {
      earliest = effective
    }
  }
  return earliest
}

export function createHiddenOverlay(style: PredictiveEchoStyle): PredictiveEchoOverlayState {
  return { visible: false, style, cells: [], cursorRow: 0, cursorCol: 0, revision: 0 }
}

export function stampPendingInputAck(
  ops: readonly PredictionOp[],
  appliedSeq: number,
  now: number
): void {
  if (!Number.isFinite(appliedSeq) || appliedSeq <= 0 || !Number.isFinite(now)) {
    return
  }
  for (const op of ops) {
    if (op.ackedAt === null && op.inputSeq !== null && op.inputSeq <= appliedSeq) {
      op.ackedAt = now
    }
  }
}

export const HISTORY_SWIPE_GESTURE_CHANNEL = 'history-swipe:gesture'
export const HISTORY_SWIPE_WHEEL_CHANNEL = 'history-swipe:wheel'
/** Main tells the frame the swipe locked horizontally; the next gesture-channel message unlocks it. */
export const HISTORY_SWIPE_LOCK_CHANNEL = 'history-swipe:lock'
/** Renderer reports whether Orca app history can navigate back/forward so main skips locking unavailable directions. */
export const HISTORY_SWIPE_AVAILABILITY_CHANNEL = 'history-swipe:availability'

export type HistorySwipeDirection = 'back' | 'forward'
export type HistorySwipeAvailability = { back: boolean; forward: boolean }

export type HistorySwipeWheel = {
  gestureId: number
  deltaX: number
  deltaY: number
  /** The sample landed on something that scrolls horizontally, or a page cancelled it. */
  blocked: boolean
  /** Streamed remote browser page under the sample; its host-side history steps instead of Orca's. */
  remotePageId?: string
  /** Open bot item pane under the sample; a back swipe exits the item instead of switching workspaces. */
  botItemPaneId?: string
}

/** What the indicator shows; null hides it. */
export type HistorySwipeIndicatorState = {
  direction: HistorySwipeDirection
  /** Travel divided by trigger distance (0..2.5); >= 1 means releasing navigates. */
  progress: number
  /** The browser page the swipe is over, or null for Orca's own UI. */
  browserPageId: string | null
  /** The open bot item pane a back swipe exits, when over one. */
  botItemPaneId?: string | null
}

export type HistorySwipeUpdate =
  | {
      kind: 'progress'
      direction: HistorySwipeDirection
      progress: number
      remotePageId?: string
      botItemPaneId?: string
    }
  | {
      kind: 'commit'
      direction: HistorySwipeDirection
      remotePageId?: string
      botItemPaneId?: string
    }
  | { kind: 'cancel' }

// Tuning in CSS px of trackpad travel (close to Safari's feel).
export const HISTORY_SWIPE_TRIGGER_DISTANCE = 120
const AXIS_LOCK_DISTANCE = 12
const AXIS_LOCK_RATIO = 1.4
const MAX_PROGRESS = 2.5

type GestureState =
  | { kind: 'idle' }
  | { kind: 'pending'; sumX: number; sumY: number }
  | { kind: 'tracking'; direction: HistorySwipeDirection; distance: number }
  // Not a swipe, or one already decided: ignore remaining samples.
  | { kind: 'ignored' }

/**
 * Turns one native trackpad scroll gesture's wheel samples into progress and, when the
 * gesture ends past the trigger distance, at most one history step.
 */
export class HistorySwipeGesture {
  private static generation = 0
  private activeId: number | null = null
  private state: GestureState = { kind: 'idle' }

  get isDeciding(): boolean {
    return this.state.kind === 'pending' || this.state.kind === 'tracking'
  }

  begin(): number {
    this.activeId = ++HistorySwipeGesture.generation
    this.state = { kind: 'pending', sumX: 0, sumY: 0 }
    return this.activeId
  }

  /** Settle a tracked swipe once and ignore subsequent momentum samples. */
  release(): HistorySwipeUpdate | null {
    const state = this.state
    if (state.kind === 'pending') {
      this.state = { kind: 'ignored' }
      return null
    }
    if (state.kind !== 'tracking') {
      return null
    }
    this.state = { kind: 'ignored' }
    return state.distance >= HISTORY_SWIPE_TRIGGER_DISTANCE
      ? { kind: 'commit', direction: state.direction }
      : { kind: 'cancel' }
  }

  /** The native gesture ended (or focus left): settle any tracked swipe. */
  end(): HistorySwipeUpdate | null {
    const update = this.release()
    this.activeId = null
    this.state = { kind: 'idle' }
    return update
  }

  record(wheel: HistorySwipeWheel): HistorySwipeUpdate | null {
    const state = this.state
    if (wheel.gestureId !== this.activeId) {
      return null
    }
    if (state.kind === 'pending') {
      if (wheel.blocked) {
        this.state = { kind: 'ignored' }
        return null
      }
      state.sumX += wheel.deltaX
      state.sumY += wheel.deltaY
      const absX = Math.abs(state.sumX)
      const absY = Math.abs(state.sumY)
      if (absX + absY < AXIS_LOCK_DISTANCE) {
        return null
      }
      if (absX <= absY * AXIS_LOCK_RATIO) {
        this.state = { kind: 'ignored' }
        return null
      }
      this.state = {
        kind: 'tracking',
        direction: state.sumX < 0 ? 'back' : 'forward',
        distance: absX
      }
      return this.progress()
    }
    if (state.kind !== 'tracking') {
      return null
    }
    // Why: once locked horizontally, vertical drift is ignored and only lift/end settles.
    const delta = state.direction === 'back' ? -wheel.deltaX : wheel.deltaX
    // Reversing past start clamps to 0 and hides the arrow; moving back the locked way re-arms without flipping.
    state.distance = Math.max(0, state.distance + delta)
    return this.progress()
  }

  private progress(): HistorySwipeUpdate | null {
    const state = this.state
    if (state.kind !== 'tracking') {
      return null
    }
    return {
      kind: 'progress',
      direction: state.direction,
      progress: Math.min(MAX_PROGRESS, state.distance / HISTORY_SWIPE_TRIGGER_DISTANCE)
    }
  }
}

function readOptionalTargetId(record: object, key: string): string | undefined | null {
  if (!(key in record)) {
    return undefined
  }
  const candidate = (record as Record<string, unknown>)[key]
  if (candidate === undefined) {
    return undefined
  }
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null
}

export function readHistorySwipeWheel(value: unknown): HistorySwipeWheel | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('gestureId' in value) ||
    typeof value.gestureId !== 'number' ||
    !Number.isSafeInteger(value.gestureId) ||
    !('deltaX' in value) ||
    typeof value.deltaX !== 'number' ||
    !Number.isFinite(value.deltaX) ||
    !('deltaY' in value) ||
    typeof value.deltaY !== 'number' ||
    !Number.isFinite(value.deltaY) ||
    !('blocked' in value) ||
    typeof value.blocked !== 'boolean'
  ) {
    return null
  }
  const remotePageId = readOptionalTargetId(value, 'remotePageId')
  const botItemPaneId = readOptionalTargetId(value, 'botItemPaneId')
  if (remotePageId === null || botItemPaneId === null) {
    return null
  }
  return {
    gestureId: value.gestureId,
    deltaX: value.deltaX,
    deltaY: value.deltaY,
    blocked: value.blocked,
    ...(remotePageId ? { remotePageId } : {}),
    ...(botItemPaneId ? { botItemPaneId } : {})
  }
}

export function readHistorySwipeAvailability(value: unknown): HistorySwipeAvailability | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('back' in value) ||
    typeof value.back !== 'boolean' ||
    !('forward' in value) ||
    typeof value.forward !== 'boolean'
  ) {
    return null
  }
  return {
    back: value.back,
    forward: value.forward
  }
}

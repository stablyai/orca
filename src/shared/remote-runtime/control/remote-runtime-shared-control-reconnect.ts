import { withReconnectJitter } from '../../network/reconnect-jitter'

const ACTIVE_RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000]
const IDLE_RECONNECT_DELAYS_MS = [...ACTIVE_RECONNECT_DELAYS_MS, 60_000, 120_000, 300_000]

export class SharedControlReconnectScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0
  private pendingOpen: (() => void) | null = null
  private preparing = false
  private skipsNextWait = false

  get isScheduled(): boolean {
    return this.timer !== null
  }

  get attemptCount(): number {
    return this.attempt
  }

  schedule(args: {
    intentionallyClosed: boolean
    delaysMs: readonly number[]
    notBeforeMs?: number
    open: () => void
  }): void {
    if (this.timer || args.intentionallyClosed) {
      return
    }
    // Why: a passive subscription owns recovery until its caller closes it; roaming outages are unbounded.
    this.pendingOpen = args.open
    const scheduled = scheduleSharedControlReconnect({
      ...args,
      current: this.timer,
      reconnectAttempt: this.attempt,
      open: () => {
        this.timer = null
        this.pendingOpen = null
        args.open()
      }
    })
    this.timer = scheduled.timer
    this.attempt = scheduled.reconnectAttempt
    this.preparing = false
    // Not the wait a refusing host set.
    if (this.skipsNextWait && !args.notBeforeMs) {
      this.endWait()
    }
  }

  scheduleWithDefaultBackoff(
    intentionallyClosed: boolean,
    open: () => void,
    notBeforeMs = 0
  ): void {
    this.schedule({
      intentionallyClosed,
      delaysMs: ACTIVE_RECONNECT_DELAYS_MS,
      notBeforeMs,
      open
    })
  }

  scheduleWithIdleBackoff(intentionallyClosed: boolean, open: () => void, notBeforeMs = 0): void {
    this.schedule({ intentionallyClosed, delaysMs: IDLE_RECONNECT_DELAYS_MS, notBeforeMs, open })
  }

  scheduleAfterSocketClose(args: {
    intentionallyClosed: boolean
    manuallyDisconnected: boolean
    capabilityPaused: boolean
    subscriptionCount: number
    notBeforeMs?: number
    open: () => void
  }): void {
    if (
      args.intentionallyClosed ||
      args.manuallyDisconnected ||
      (args.subscriptionCount === 0 && args.capabilityPaused)
    ) {
      return
    }
    if (args.subscriptionCount > 0) {
      this.scheduleWithDefaultBackoff(args.intentionallyClosed, args.open, args.notBeforeMs)
      return
    }
    this.scheduleWithIdleBackoff(args.intentionallyClosed, args.open, args.notBeforeMs)
  }

  // Why: OS resume / browser online should advance an already-scheduled reconnect, not start a new one.
  retryNow(): boolean {
    // Wake evidence resets backoff even with an open in flight, without starting a parallel retry (#9092).
    this.attempt = 0
    return this.openWaiting()
  }

  /** Opens now, or as soon as the retry still being prepared would start to wait. The count stays: if
   *  this one fails too, the next waits longer. */
  endWait(): void {
    this.skipsNextWait = !this.openWaiting() && this.preparing
  }

  private openWaiting(): boolean {
    if (!this.timer || !this.pendingOpen) {
      return false
    }
    clearTimeout(this.timer)
    this.timer = null
    const open = this.pendingOpen
    this.pendingOpen = null
    open()
    return true
  }

  /** The connection dropped and a retry is to be scheduled, once what may hold it back is known. */
  prepare(): void {
    this.preparing = true
  }

  clear(): void {
    this.preparing = false
    this.skipsNextWait = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pendingOpen = null
  }

  resetAttempt(): void {
    this.attempt = 0
  }
}

function scheduleSharedControlReconnect(args: {
  current: ReturnType<typeof setTimeout> | null
  intentionallyClosed: boolean
  reconnectAttempt: number
  delaysMs: readonly number[]
  notBeforeMs?: number
  open: () => void
}): { timer: ReturnType<typeof setTimeout> | null; reconnectAttempt: number } {
  if (args.current || args.intentionallyClosed) {
    return { timer: args.current, reconnectAttempt: args.reconnectAttempt }
  }
  // A wait the host's own refusal set replaces the backoff: it grows and is jittered already.
  const delay =
    args.notBeforeMs ||
    withReconnectJitter(args.delaysMs[Math.min(args.reconnectAttempt, args.delaysMs.length - 1)])
  const timer = setTimeout(args.open, delay)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }
  return { timer, reconnectAttempt: args.reconnectAttempt + 1 }
}

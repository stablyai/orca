import { withReconnectJitter } from '../../network/reconnect-jitter'
import { unrefTimer } from '../../timers/unref-timer'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import { unrefTimer } from '../../timers/unref-timer'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'

const ACTIVE_RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000]
const IDLE_RECONNECT_DELAYS_MS = [...ACTIVE_RECONNECT_DELAYS_MS, 60_000, 120_000, 300_000]
/** About 27 minutes on the active ladder before the circuit opens. */
export const RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES = 60
export const RECONNECT_CIRCUIT_OPEN_DELAY_MS = 300_000
/**
 * Failed sockets in a row, with no stable ready between them, that open the circuit: about 27
 * minutes on the active ladder, so an outage that ends recovers on the ladder, not the circuit.
 */
export const RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES = 60
/** The open circuit's retry interval, until a stable ready, wake evidence or a reset closes it. */
export const RECONNECT_CIRCUIT_OPEN_DELAY_MS = 300_000

export class SharedControlReconnectScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Failed sockets since the last stable ready, wake or reset; it indexes the ladder. */
  private attempt = 0
  private pendingOpen: (() => void) | null = null
  private preparing = false
  private skipsNextWait = false
  /** The current failure's monotonic deadline, or 0 before it is counted. */
  private retryAt = 0

  get isScheduled(): boolean {
    return this.timer !== null
  }

  get attemptCount(): number {
    return this.attempt
  }

  get circuitOpen(): boolean {
    return this.attempt >= RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES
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
    const failureAt = this.retryAt
    if (failureAt) {
      // noteFailure already counted this attempt; preserve both its and the host's deadline.
      this.arm(args.open, Math.max(failureAt, monotonicNow() + (args.notBeforeMs ?? 0)))
      this.retryAt = 0
      this.preparing = false
    } else {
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
    }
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

  /** Count a failure before the async hold so demand cannot bypass its backoff (#58440). */
  noteFailure(subscriptionCount: number): boolean {
    this.attempt += 1
    const delays = subscriptionCount > 0 ? ACTIVE_RECONNECT_DELAYS_MS : IDLE_RECONNECT_DELAYS_MS
    const delayMs = this.circuitOpen
      ? RECONNECT_CIRCUIT_OPEN_DELAY_MS
      : delays[Math.min(this.attempt - 1, delays.length - 1)]
    this.retryAt = monotonicNow() + withReconnectJitter(delayMs)
    return this.attempt === RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES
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

  /** Demand waits for the current failure's retry instead of starting a parallel dial (#58440). */
  deferDemandOpen(open: () => void): boolean {
    if (this.timer) {
      return true
    }
    if (this.retryAt <= monotonicNow()) {
      return false
    }
    this.arm(open, this.retryAt)
    return true
  }

  // Why: OS resume / browser online should advance an already-scheduled reconnect, not start a new one.
  retryNow(): boolean {
    // Wake evidence resets backoff even with an open in flight, without starting a parallel retry (#9092).
    this.resetAttempt()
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
    this.retryAt = 0
  }

  resetAttempt(): void {
    this.attempt = 0
    this.retryAt = 0
  }

  private arm(open: () => void, at: number): void {
    this.pendingOpen = open
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.pendingOpen = null
        open()
      },
      Math.max(0, at - monotonicNow())
    )
    unrefTimer(this.timer)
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
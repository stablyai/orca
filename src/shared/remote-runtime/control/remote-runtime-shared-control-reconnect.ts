import { withReconnectJitter } from '../../network/reconnect-jitter'
import { unrefTimer } from '../../timers/unref-timer'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import type { RemoteRuntimeSharedControlConnectionOptions } from './remote-runtime-shared-control-types'

const ACTIVE_RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000]
const IDLE_RECONNECT_DELAYS_MS = [...ACTIVE_RECONNECT_DELAYS_MS, 60_000, 120_000, 300_000]
/** About 27 minutes on the active ladder before the circuit opens. */
export const RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES = 60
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
  /** With the circuit open, no caller dials again within this interval. */
  private dialedAt = 0

  constructor(
    private readonly options: () => Pick<
      RemoteRuntimeSharedControlConnectionOptions,
      'retryNotBeforeMs'
    > = () => ({})
  ) {}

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
      // The failure was already counted; preserve both its and the host's deadline.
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

  /** Every failure counts, even one superseded by a subscriber's recovery dial (#58440). */
  countFailure(): boolean {
    this.attempt += 1
    return this.attempt === RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES
  }

  /** Write the deadline before the async hold so demand cannot bypass it (#58440). */
  startBackoff(subscriptionCount: number): void {
    const delays = subscriptionCount > 0 ? ACTIVE_RECONNECT_DELAYS_MS : IDLE_RECONNECT_DELAYS_MS
    const delayMs = this.circuitOpen
      ? RECONNECT_CIRCUIT_OPEN_DELAY_MS
      : delays[Math.min(this.attempt - 1, delays.length - 1)]
    this.retryAt = monotonicNow() + withReconnectJitter(delayMs)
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
    // This failure's backoff supersedes a demand armed before the failure was counted.
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (args.subscriptionCount > 0) {
      this.scheduleWithDefaultBackoff(args.intentionallyClosed, args.open, args.notBeforeMs)
      return
    }
    this.scheduleWithIdleBackoff(args.intentionallyClosed, args.open, args.notBeforeMs)
  }

  /** Demand waits for the failure's retry or open circuit instead of dialing in parallel (#58440). */
  deferDemandOpen(open: () => void): boolean {
    if (this.timer) {
      return true
    }
    // A subscriber may redial from onError before its close is counted.
    const holdUntil = Math.max(
      this.retryAt,
      this.circuitOpen ? this.dialedAt + RECONNECT_CIRCUIT_OPEN_DELAY_MS : 0,
      monotonicNow() + (this.options().retryNotBeforeMs?.() ?? 0)
    )
    if (holdUntil <= monotonicNow()) {
      return false
    }
    this.arm(open, holdUntil)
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

  /** A dial starts: the armed retry is spent and the circuit times from now. */
  beginDial(): void {
    this.clear()
    this.dialedAt = monotonicNow()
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

  /** A terminal refusal stops pending retries; the next call opens on demand. */
  reset(): void {
    this.clear()
    this.resetAttempt()
  }

  resetAttempt(): void {
    this.attempt = 0
    this.retryAt = 0
  }

  private arm(open: () => void, at: number): void {
    if (this.timer) {
      return
    }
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

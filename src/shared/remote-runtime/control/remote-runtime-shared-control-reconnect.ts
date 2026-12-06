import { withReconnectJitter } from '../../network/reconnect-jitter'
import { unrefTimer } from '../../timers/unref-timer'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'

const ACTIVE_RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000]
const IDLE_RECONNECT_DELAYS_MS = [...ACTIVE_RECONNECT_DELAYS_MS, 60_000, 120_000, 300_000]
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
  /** When the last failure's backoff runs out, on the monotonic clock so a wall-clock step back
   *  can't postpone the retry; 0 once a dial starts. */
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

  /**
   * A socket failed and may be retried. It earns its backoff here, before the async hold check, so
   * a caller its close rejected waits the backoff out instead of redialing at once (#58440).
   * True for the failure that opened the circuit.
   */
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
    open: () => void
  }): void {
    if (
      args.intentionallyClosed ||
      args.manuallyDisconnected ||
      (args.subscriptionCount === 0 && args.capabilityPaused)
    ) {
      return
    }
    // Why: a passive subscription owns recovery until its caller closes it; roaming outages are unbounded.
    this.arm(args.open)
  }

  /**
   * Whether a caller waiting for ready must not dial now: a retry is armed (it dials for this
   * caller too, and is never cancelled for it), or the last failure's backoff still runs, which
   * arms that retry now. Demand never dials faster than the ladder (#58440).
   */
  deferDemandOpen(open: () => void): boolean {
    if (this.timer) {
      return true
    }
    if (this.retryAt <= monotonicNow()) {
      return false
    }
    this.arm(open)
    return true
  }

  // Why: OS resume / browser online should advance an already-scheduled reconnect, not start a new one.
  retryNow(): boolean {
    // Wake evidence resets backoff even with an open in flight, without starting a parallel retry (#9092).
    this.resetAttempt()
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

  /** A dial starts, or the retry stands down: nothing is pending until the next failure. */
  clear(): void {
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

  private arm(open: () => void): void {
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
      Math.max(0, this.retryAt - monotonicNow())
    )
    unrefTimer(this.timer)
  }
}

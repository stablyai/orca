import { unrefTimer } from '../../timers/unref-timer'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'

export const SHARED_CONTROL_CLOSE_SAMPLE_WINDOW_MS = 5 * 60_000
/** Closes of one key reported in full per window; the rest are only counted. */
export const SHARED_CONTROL_CLOSE_SAMPLE_BURST = 3
const MAX_SAMPLED_KEYS = 256

export type SharedControlCloseSampleKey = {
  environmentId: string
  /** A refused handshake and a refused TCP connect differ here even with no close code. */
  cause: string
  closeCode: number | null
  state: string
}

/** The closes of one key a window did not report, reported once when the window ends. */
export type SharedControlCloseSummary = SharedControlCloseSampleKey & {
  suppressedCount: number
  windowMs: number
}

type SampleWindow = {
  key: SharedControlCloseSampleKey
  startedAt: number
  reported: number
  suppressed: number
}

/**
 * Samples socket-close reports by environment, cause, close code and state. A host refusing every
 * dial closes one socket per attempt, so past the first few of a key in a window each close is
 * only counted, and every count reaches exactly one summary when its window ends (#58440).
 */
export class SharedControlCloseSampler {
  private readonly windows = new Map<string, SampleWindow>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly onSummary: (summary: SharedControlCloseSummary) => void) {}

  /** Whether this close is reported in full; one that isn't is counted into its key's summary. */
  admit(key: SharedControlCloseSampleKey, now = monotonicNow()): boolean {
    const id = `${key.environmentId}|${key.cause}|${key.closeCode ?? 'none'}|${key.state}`
    let window = this.windows.get(id)
    if (window && now - window.startedAt >= SHARED_CONTROL_CLOSE_SAMPLE_WINDOW_MS) {
      this.end(id, window)
      window = undefined
    }
    if (!window) {
      window = { key, startedAt: now, reported: 0, suppressed: 0 }
      this.windows.set(id, window)
      this.evictOverflow()
    }
    if (window.reported < SHARED_CONTROL_CLOSE_SAMPLE_BURST) {
      window.reported += 1
      return true
    }
    window.suppressed += 1
    this.armFlush(now)
    return false
  }

  /** Summarizes every window that has ended; the flush timer runs this. */
  flush(now = monotonicNow()): void {
    for (const [id, window] of this.windows) {
      if (now - window.startedAt >= SHARED_CONTROL_CLOSE_SAMPLE_WINDOW_MS) {
        this.end(id, window)
      }
    }
  }

  private end(id: string, window: SampleWindow): void {
    this.windows.delete(id)
    if (window.suppressed === 0) {
      return
    }
    try {
      this.onSummary({
        ...window.key,
        suppressedCount: window.suppressed,
        windowMs: SHARED_CONTROL_CLOSE_SAMPLE_WINDOW_MS
      })
    } catch {
      // Diagnostics must not fail the close that reported them.
    }
  }

  // Why: environments come and go; the oldest window is summarized early rather than its count lost.
  private evictOverflow(): void {
    for (const [id, window] of this.windows) {
      if (this.windows.size <= MAX_SAMPLED_KEYS) {
        return
      }
      this.end(id, window)
    }
  }

  /** One timer at a time, armed only while a window holds unreported closes. */
  private armFlush(now: number): void {
    if (this.flushTimer) {
      return
    }
    let endsAt = Infinity
    for (const window of this.windows.values()) {
      if (window.suppressed > 0) {
        endsAt = Math.min(endsAt, window.startedAt + SHARED_CONTROL_CLOSE_SAMPLE_WINDOW_MS)
      }
    }
    if (endsAt === Infinity) {
      return
    }
    this.flushTimer = setTimeout(
      () => {
        this.flushTimer = null
        const firedAt = monotonicNow()
        this.flush(firedAt)
        this.armFlush(firedAt)
      },
      Math.max(0, endsAt - now)
    )
    unrefTimer(this.flushTimer)
  }
}

import {
  DEFAULT_ENTER_RTT_MS,
  DEFAULT_EXIT_RTT_MS,
  DEFAULT_SINGLE_KEY_GLITCH_MS,
  EXIT_CONSECUTIVE_LOW_SAMPLES
} from './policy'

const MAX_RTT_SAMPLE_MS = 3_000
const SRTT_EWMA_ALPHA = 0.25

export type AdaptiveRttGateOptions = {
  readonly enterRttMs?: number
  readonly exitRttMs?: number
  readonly singleKeyGlitchMs?: number
}

/** Tracks smoothed echo RTT and gates adaptive prediction with hysteresis. */
export class AdaptiveRttGate {
  private readonly enterRttMs: number
  private readonly exitRttMs: number
  private readonly singleKeyGlitchMs: number
  private srttMs: number | null = null
  private active = false
  private consecutiveLowSamples = 0

  constructor(options: AdaptiveRttGateOptions = {}) {
    this.enterRttMs = options.enterRttMs ?? DEFAULT_ENTER_RTT_MS
    this.exitRttMs = options.exitRttMs ?? DEFAULT_EXIT_RTT_MS
    this.singleKeyGlitchMs = options.singleKeyGlitchMs ?? DEFAULT_SINGLE_KEY_GLITCH_MS
  }

  getSmoothedRttMs(): number | null {
    return this.srttMs
  }

  isActive(): boolean {
    return this.active
  }

  recordSample(sampleMs: number): void {
    if (!Number.isFinite(sampleMs) || sampleMs < 0 || sampleMs > MAX_RTT_SAMPLE_MS) {
      return
    }
    this.srttMs =
      this.srttMs === null
        ? sampleMs
        : this.srttMs * (1 - SRTT_EWMA_ALPHA) + sampleMs * SRTT_EWMA_ALPHA
    if (!this.active) {
      if (this.srttMs >= this.enterRttMs || sampleMs >= this.singleKeyGlitchMs) {
        this.active = true
        this.consecutiveLowSamples = 0
      }
      return
    }
    if (sampleMs < this.exitRttMs) {
      this.consecutiveLowSamples += 1
      if (
        this.consecutiveLowSamples >= EXIT_CONSECUTIVE_LOW_SAMPLES &&
        this.srttMs < this.exitRttMs
      ) {
        this.active = false
        this.consecutiveLowSamples = 0
      }
      return
    }
    this.consecutiveLowSamples = 0
  }
}

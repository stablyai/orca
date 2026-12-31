// Combine every daemon’s published automatic work before per-host restore admission.
import type { SpawnAdmissionLimits, SpawnCharge } from './spawn-admission-contract'
import type { SpawnAdmissionState } from './host-spawn-admission'

/** Automatic work another daemon on this host published. */
export type OtherAutomaticWork = {
  inFlight: number
  live: number
  /** When it admitted automatic forks, within the history window. */
  admits: readonly number[]
}

export const NO_OTHER_AUTOMATIC_WORK: OtherAutomaticWork = { inFlight: 0, live: 0, admits: [] }

// Why 10 s: past three times the bucket's full refill, an older admit barely moves the result.
export const AUTOMATIC_ADMIT_HISTORY_MS = 10_000

export function recentAutomaticAdmits(admits: readonly number[], now: number): number[] {
  const recent: number[] = []
  appendRecentAdmits(recent, admits, now)
  return recent
}

function appendRecentAdmits(target: number[], admits: readonly number[], now: number): void {
  for (let i = 0; i < admits.length; i++) {
    const at = admits[i]!
    if (at <= now && now - at <= AUTOMATIC_ADMIT_HISTORY_MS) {
      target.push(at)
    }
  }
}

/** Replays every daemon's recent admits through one bucket that was full at the window start. */
function hostBucketTokens(
  ownAdmits: readonly number[],
  otherAdmits: readonly number[],
  limits: SpawnAdmissionLimits,
  now: number
): number {
  const perMs = limits.automaticTokensPerSecond / 1000
  let tokens = limits.automaticBurst
  let at = now - AUTOMATIC_ADMIT_HISTORY_MS
  const recent: number[] = []
  appendRecentAdmits(recent, ownAdmits, now)
  appendRecentAdmits(recent, otherAdmits, now)
  if (recent.length > 1) {
    recent.sort((a, b) => a - b)
  }
  for (let i = 0; i < recent.length; i++) {
    const admit = recent[i]!
    tokens = Math.max(0, Math.min(limits.automaticBurst, tokens + (admit - at) * perMs) - 1)
    at = admit
  }
  return Math.min(limits.automaticBurst, tokens + (now - at) * perMs)
}

/** Combine local/other-daemon live and in-flight work, with rate tokens no fuller than either view.
 * Use only for one policy decision; accounting remains daemon-local. */
export function withOtherDaemonsAutomaticWork(
  state: SpawnAdmissionState,
  others: OtherAutomaticWork,
  ownAdmits: readonly number[],
  limits: SpawnAdmissionLimits,
  now: number
): SpawnAdmissionState {
  if (others.inFlight === 0 && others.live === 0 && others.admits.length === 0) {
    return state
  }
  const ownElapsed = Math.max(0, now - state.automaticBucket.updatedAt)
  const ownTokens = Math.min(
    limits.automaticBurst,
    state.automaticBucket.tokens + (ownElapsed * limits.automaticTokensPerSecond) / 1000
  )
  const inFlight = {
    interactive: state.inFlight.interactive,
    user: state.inFlight.user,
    automatic: state.inFlight.automatic + others.inFlight
  } satisfies Record<SpawnCharge, number>
  return {
    inFlight,
    liveAutomatic: state.liveAutomatic + others.live,
    automaticBucket: {
      tokens: Math.min(ownTokens, hostBucketTokens(ownAdmits, others.admits, limits, now)),
      updatedAt: now
    },
    userResumeBuckets: state.userResumeBuckets
  } satisfies Record<keyof SpawnAdmissionState, unknown> & SpawnAdmissionState
}

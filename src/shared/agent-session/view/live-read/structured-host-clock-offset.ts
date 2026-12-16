import type { StructuredAgentHostClock } from './structured-agent-session-reducer'

/** Smaller skew is delivery jitter, below the precision of displayed clocks. */
export const HOST_CLOCK_SKEW_THRESHOLD_MS = 1_000

/** Client clock minus host clock, rounded to whole seconds so jitter keeps memoized rows. */
export function structuredHostClockOffsetMs(
  hostClock: StructuredAgentHostClock | null | undefined
): number {
  if (!hostClock) {
    return 0
  }
  const offsetMs = hostClock.receivedAt - hostClock.hostNow
  return Math.abs(offsetMs) < HOST_CLOCK_SKEW_THRESHOLD_MS
    ? 0
    : Math.round(offsetMs / HOST_CLOCK_SKEW_THRESHOLD_MS) * HOST_CLOCK_SKEW_THRESHOLD_MS
}

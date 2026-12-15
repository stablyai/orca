import type { StructuredAgentHostClock } from '../../../agent-session/view/live-read/structured-agent-session-reducer'

/** One client-clock anchor per active provider-continued goal episode. */
export type StructuredAgentGoalClockLatch = {
  key: string
  firstSeenAt: number
  hostNow?: number
}

export type StructuredAgentGoalClockReader = () => number

/** Keep elapsed time monotonic across follow-up turns without subtracting two clocks. */
export function stepStructuredAgentGoalClock(input: {
  key: string | null
  hostStartedAt?: number
  now: StructuredAgentGoalClockReader
  hostClock: StructuredAgentHostClock | null | undefined
  latch: StructuredAgentGoalClockLatch | null
}): { latch: StructuredAgentGoalClockLatch | null; startedAt: number | null } {
  if (input.key === null) {
    return { latch: null, startedAt: null }
  }
  const seenAt = input.now()
  let next =
    input.latch?.key === input.key
      ? input.latch
      : {
          key: input.key,
          firstSeenAt: seenAt,
          ...(input.hostClock
            ? {
                hostNow: input.hostClock.hostNow + (seenAt - input.hostClock.receivedAt)
              }
            : {})
        }
  // Re-anchor once when a host clock arrives late for a timestamped goal.
  if (next.hostNow === undefined && input.hostClock && input.hostStartedAt !== undefined) {
    next = {
      ...next,
      firstSeenAt: seenAt,
      hostNow: input.hostClock.hostNow + (seenAt - input.hostClock.receivedAt)
    }
  }
  const hostNow =
    next.hostNow ??
    (input.hostClock ? input.hostClock.hostNow + (seenAt - input.hostClock.receivedAt) : undefined)
  const hostElapsed =
    input.hostStartedAt !== undefined && hostNow !== undefined
      ? Math.max(0, hostNow - input.hostStartedAt)
      : 0
  return { latch: next, startedAt: next.firstSeenAt - hostElapsed }
}

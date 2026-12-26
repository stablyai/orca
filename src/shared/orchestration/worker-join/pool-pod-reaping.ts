import type { ObservedPoolPod, PoolDemand, PoolPodMember } from './pool-pod-plan'

/** A pod that never joins this long after it was made is treated as crashed. */
export const POD_JOIN_GRACE_MS = 10 * 60_000
/** A joined pod whose member stays disconnected this long is gone. */
export const POD_LOST_GRACE_MS = 2 * 60_000

/**
 * Whether the pod's member joined since the pod was made. A pod on a kept volume carries its old
 * member's name: until it connects, that member's old disconnect is not this pod's.
 */
export function joinedThisPod(pod: ObservedPoolPod, member: PoolPodMember | undefined): boolean {
  return (
    member !== undefined &&
    (member.connected ||
      member.disconnectedSinceMs === null ||
      member.disconnectedSinceMs > pod.createdAtMs)
  )
}

/** Why a pod goes now, or null to keep it. */
export function deadReason(
  pod: ObservedPoolPod,
  member: PoolPodMember | undefined,
  demands: readonly PoolDemand[],
  nowMs: number
): string | null {
  const age = nowMs - pod.createdAtMs
  if (pod.phase === 'failed') {
    return pod.problem?.message ?? 'it ended'
  }
  if (!joinedThisPod(pod, member)) {
    // A pod that cannot be scheduled waits for room while its start waits; any other that never joins is reaped.
    if (pod.problem?.kind === 'no-room') {
      return pod.demand !== null && !demands.some((d) => d.key === pod.demand)
        ? 'its start is gone'
        : null
    }
    return age > POD_JOIN_GRACE_MS ? 'it never joined' : null
  }
  if (
    member &&
    !member.connected &&
    member.disconnectedSinceMs !== null &&
    nowMs - member.disconnectedSinceMs > POD_LOST_GRACE_MS
  ) {
    return 'its member is gone'
  }
  return null
}

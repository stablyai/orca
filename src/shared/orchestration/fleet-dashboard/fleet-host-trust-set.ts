import { HOST_TRUST_TIERS, type HostTrustTier } from '../hosts/host-registry-contract'

/** How a trust change ended: the tier holds, the coordinator refused, or it kept another tier. */
export type FleetTrustSetOutcome =
  | { kind: 'set' }
  | { kind: 'refused'; reason: string }
  | { kind: 'kept'; trust: HostTrustTier | null }

function refusalText(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message)
  }
  return String(error)
}

function answeredTrust(answer: unknown): HostTrustTier | null {
  const settings =
    typeof answer === 'object' && answer !== null && 'settings' in answer ? answer.settings : null
  const trust =
    typeof settings === 'object' && settings !== null && 'trust' in settings ? settings.trust : null
  return HOST_TRUST_TIERS.find((tier) => tier === trust) ?? null
}

/** Sets a host's trust on the coordinator whose fleet lists it (a worker's ID means nothing to any
 *  other) and reads the answer back, so a refusal or a tier that did not hold is never silent. */
export async function setFleetHostTrust<Target>(
  call: (target: Target, method: string, params: unknown) => Promise<unknown>,
  coordinator: Target,
  host: string,
  trust: HostTrustTier
): Promise<FleetTrustSetOutcome> {
  let answer: unknown
  try {
    answer = await call(coordinator, 'orchestration.hostSet', { host, trust })
  } catch (error) {
    return { kind: 'refused', reason: refusalText(error) }
  }
  const held = answeredTrust(answer)
  return held === trust ? { kind: 'set' } : { kind: 'kept', trust: held }
}

import type {
  SaelixConnectAuthenticationMethod,
  SaelixConnectManifest
} from '../saelix-connect/discovery-manifest'
import type {
  MiotsuAuthenticationDecision,
  MiotsuAuthenticationPin
} from './miotsu-connection-types'

export function miotsuAuthenticationPin(
  method: SaelixConnectAuthenticationMethod
): MiotsuAuthenticationPin {
  return method.header === 'Authorization'
    ? { type: 'api-key', header: 'Authorization', scheme: 'Bearer' }
    : { type: 'api-key', header: 'x-api-key' }
}

export function sameMiotsuAuthenticationPin(
  left: MiotsuAuthenticationPin,
  right: MiotsuAuthenticationPin
): boolean {
  return left.type === right.type && left.header === right.header && left.scheme === right.scheme
}

/**
 * Pins the first advertised method at connect time. A refresh that changes the method, header or
 * scheme is surfaced as a confirmation, never an automatic update. REQ-043.
 */
export function evaluateMiotsuAuthentication(
  manifest: SaelixConnectManifest,
  pinned?: MiotsuAuthenticationPin
): MiotsuAuthenticationDecision {
  const methods = manifest.api.authentication ?? []
  if (pinned === undefined) {
    const first = methods[0]
    return first === undefined
      ? { status: 'none' }
      : { status: 'pinned', pin: miotsuAuthenticationPin(first) }
  }
  // A refresh that keeps the pinned method verbatim is not a change, even if order shifted.
  if (
    methods.some((method) => sameMiotsuAuthenticationPin(pinned, miotsuAuthenticationPin(method)))
  ) {
    return { status: 'pinned', pin: pinned }
  }
  const first = methods[0]
  return {
    status: 'reconfirmation_required',
    pinned,
    next: first === undefined ? null : miotsuAuthenticationPin(first)
  }
}

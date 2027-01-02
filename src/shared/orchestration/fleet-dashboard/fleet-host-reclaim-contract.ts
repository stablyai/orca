import type {
  SpaceReclaimApplyResult,
  SpaceReclaimScanResult
} from '../../workspace-disk-space/space-reclaim-types'

/** Advertised with the Fleet page: orchestration.fleetHostReclaimScan/Apply free up space on a host. */
export const FLEET_HOST_RECLAIM_RUNTIME_CAPABILITY = 'orchestration.fleet-host-reclaim.v1'

/** One host's reclaim scan as the coordinator relays it; needs-update when the host has no reclaim. */
export type FleetHostReclaimScan =
  | { kind: 'ok'; result: SpaceReclaimScanResult }
  | { kind: 'needs-update' }

export function readFleetHostReclaimScan(value: unknown): FleetHostReclaimScan | null {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return null
  }
  if (value.kind === 'needs-update') {
    return { kind: 'needs-update' }
  }
  return value.kind === 'ok' && 'result' in value && isSpaceReclaimScanResult(value.result)
    ? { kind: 'ok', result: value.result }
    : null
}

export function isSpaceReclaimScanResult(value: unknown): value is SpaceReclaimScanResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scanId' in value &&
    typeof value.scanId === 'string' &&
    'candidates' in value &&
    Array.isArray(value.candidates)
  )
}

export function readSpaceReclaimApplyResult(value: unknown): SpaceReclaimApplyResult | null {
  if (typeof value !== 'object' || value === null || !('ok' in value)) {
    return null
  }
  if (value.ok === true) {
    const freed = 'freedBytes' in value ? value.freedBytes : null
    return { ok: true, freedBytes: typeof freed === 'number' ? freed : null }
  }
  const reason = 'reason' in value ? value.reason : null
  const message = 'message' in value && typeof value.message === 'string' ? value.message : ''
  return {
    ok: false,
    reason: reason === 'not-found' || reason === 'has-work' ? reason : 'failed',
    message
  }
}

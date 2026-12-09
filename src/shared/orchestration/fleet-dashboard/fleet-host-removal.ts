import { COORDINATOR_HOST_ID } from '../hosts/host-registry-contract'
import type { FleetHost } from './fleet-dashboard-contract'

/** `orchestration.hostRemove` refuses this code while the host runs workers; `force` stops them. */
export const HOST_REMOVE_BUSY_CODE = 'host_busy'

/** A host the owner may remove: any but the coordinator whose lease is not live (never seen counts). */
export function isRemovableFleetHost(
  host: Pick<FleetHost, 'environmentId' | 'leaseState'>
): boolean {
  return host.environmentId !== COORDINATOR_HOST_ID && host.leaseState !== 'live'
}

import { createHash } from 'node:crypto'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'

/** Includes the compatibility endpoint, so a crash between the two publishes chooses the right list. */
export function environmentRouteBinding(
  environment: KnownRuntimeEnvironment,
  replacement?: string
): string {
  const connection = getPreferredPairedRuntimeConnection(environment)
  return createHash('sha256')
    .update(
      JSON.stringify([
        environment.id,
        environment.createdAt,
        environment.pairingRevision ?? environment.createdAt,
        environment.preferredEndpointId,
        connection.hostPublicKeyB64,
        replacement ?? connection.endpoint
      ])
    )
    .digest('hex')
}

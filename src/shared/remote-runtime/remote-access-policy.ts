import { REMOTE_SERVER_PAIRING_FAILURE_COPY } from './pairing/remote-server-pairing-failure-copy'
import { RemoteRuntimeClientError } from './remote-runtime-client-error'
import type { PairedRuntimeConnection } from './pairing/paired-runtime-connection'

export const REMOTE_ACCESS_DISABLED_CODE = 'remote_access_disabled'
/** English; RPC refusals and the CLI print it as is, and the desktop UI translates it. */
export const REMOTE_ACCESS_DISABLED_MESSAGE =
  REMOTE_SERVER_PAIRING_FAILURE_COPY.remoteAccessDisabled

// Per process: whoever reads the OS policy sets it before anything dials or listens.
let disabled = false

export function setRemoteAccessDisabledByPolicy(next: boolean): void {
  disabled = next
}

export function isRemoteAccessDisabledByPolicy(): boolean {
  return disabled
}

export function remoteAccessDisabledError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(REMOTE_ACCESS_DISABLED_CODE, REMOTE_ACCESS_DISABLED_MESSAGE)
}

/** Throws {@link remoteAccessRefusal}'s error instead of returning it. */
export function assertRemoteAccessAllowed(
  connection: Pick<PairedRuntimeConnection, 'orcaDeployed'>
): void {
  const refusal = remoteAccessRefusal(connection)
  if (refusal) {
    throw refusal
  }
}

/** Null when this connection may be dialed: always, unless policy leaves only Orca's own WSL and SSH servers. */
export function remoteAccessRefusal(
  connection: Pick<PairedRuntimeConnection, 'orcaDeployed'>
): RemoteRuntimeClientError | null {
  return disabled && !connection.orcaDeployed ? remoteAccessDisabledError() : null
}

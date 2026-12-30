import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import type { RemoteServerUpdateEntry } from './remote-server-update-entry'

/** A server's row while its update check runs; a leaf so callers can seed rows without the coordinator. */
export function checkingRemoteServerUpdateEntry(
  environment: PublicKnownRuntimeEnvironment
): RemoteServerUpdateEntry {
  return {
    environmentId: environment.id,
    name: environment.name,
    phase: 'checking',
    currentVersion: null,
    targetVersion: null,
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    managedOverSsh: Boolean(getOrcadSshDeployment(environment))
  }
}

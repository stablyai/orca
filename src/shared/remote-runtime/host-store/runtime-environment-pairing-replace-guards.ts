import {
  isEphemeralVmRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type PersistedRuntimeEnvironment,
  type RuntimeEnvironmentSource
} from '../host-catalog/runtime-environments'
import { alreadyPairedGuardCode } from '../pairing/remote-server-pairing-failure-copy'
import {
  remoteServerPairingStoreError,
  RuntimeEnvironmentStoreError
} from './runtime-environment-store-records'
import {
  overlayRuntimeEnvironmentSidecar,
  readCurrentRuntimeEnvironmentSidecarEntry
} from './runtime-environment-sidecar'

// An SSH link can leave a revision floor above the persisted pairing even after unlink.
export function currentPairing(userDataPath: string, persisted: PersistedRuntimeEnvironment) {
  const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, persisted)
  return overlayRuntimeEnvironmentSidecar(persisted, entry)
}

export function assertExpectedPairingRevision(
  environment: KnownRuntimeEnvironment,
  expectedPairingRevision?: number,
  expectedId?: string
): void {
  if (
    expectedPairingRevision !== undefined &&
    ((expectedId !== undefined && environment.id !== expectedId) ||
      (environment.pairingRevision ?? environment.createdAt) !== expectedPairingRevision)
  ) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'Environment pairing changed before the update could be saved.'
    )
  }
}

/** Refuses replacing or removing a pairing that SSH access or a managed deployment depends on. */
export function assertNoIndependentSshAccess(environment: KnownRuntimeEnvironment): void {
  // #49180: a WSL host isn't an SSH deployment, so the SSH stop/forget advice would mislead.
  if (environment.orcadDeployment?.kind === 'wsl') {
    throw remoteServerPairingStoreError('wslHostDeployment')
  }
  if (environment.orcadDeployment) {
    throw remoteServerPairingStoreError('managedDeployment')
  }
  if (environment.pendingSshAccessOperation) {
    throw remoteServerPairingStoreError('sshAccessChangePending')
  }
  if (environment.sshAccess) {
    throw remoteServerPairingStoreError('sshAccessLinked')
  }
}

/** Refuses folding a new code into a saved server that another flow owns, naming that server. */
export function assertPairingReplaceableByAdd(
  environment: KnownRuntimeEnvironment,
  source: RuntimeEnvironmentSource | undefined,
  refreshable: boolean
): void {
  const named = { name: environment.name }
  // Why: a cloud workspace pairs its own server on resume; a hand-made pairing would be swept with it.
  if (isEphemeralVmRuntimeEnvironment(environment)) {
    throw remoteServerPairingStoreError('alreadyPairedCloudWorkspace', named)
  }
  if (source === 'ephemeral-vm') {
    throw remoteServerPairingStoreError('alreadyPairedCloudIdentity', named)
  }
  if (environment.orcadDeployment?.kind === 'wsl') {
    throw remoteServerPairingStoreError('alreadyPairedWslHost', named)
  }
  try {
    assertNoIndependentSshAccess(environment)
  } catch (error) {
    const pairedCode =
      error instanceof RuntimeEnvironmentStoreError && error.pairingFailure
        ? alreadyPairedGuardCode(error.pairingFailure.errorCode)
        : null
    throw pairedCode ? remoteServerPairingStoreError(pairedCode, named) : error
  }
  // Why: only a caller that just verified the code with the host may replace a working pairing.
  if (!refreshable) {
    throw remoteServerPairingStoreError('alreadyPairedAddAgain', named)
  }
}

import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../host-catalog/remote-server-update'
import type { UpdateStatus } from '../../updater/update-status-types'

type InstallFailureProbeTransport = {
  getUpdaterStatus: (
    environmentId: string,
    timeoutMs?: number
  ) => Promise<RemoteServerUpdaterSnapshot>
}

/** Install RPC accepts before installer runs; expose restart or post-rollback install failures instead of waiting for a three-minute reconnect timeout. */
export async function readRemoteServerInstallFailure(
  environmentId: string,
  transport: InstallFailureProbeTransport,
  install: RemoteServerUpdateInstallResult,
  runtime: { runtimeId: string },
  timeoutMs?: number
): Promise<Extract<UpdateStatus, { state: 'error' }> | null> {
  // Why: without an explicit deadline this inherits the RPC client's 15s default and can outlast the caller's own wait.
  const snapshot = await transport.getUpdaterStatus(environmentId, timeoutMs)
  if (snapshot.status.state !== 'error') {
    return null
  }
  if (snapshot.runtimeId === install.runtimeId) {
    return runtime.runtimeId === install.runtimeId ? snapshot.status : null
  }
  const targetVersion = install.targetVersion.trim()
  // After a rollback, the restarted incumbent has a new runtimeId; require an install-phase failure for this target version.
  if (
    snapshot.runtimeId === runtime.runtimeId &&
    targetVersion.length > 0 &&
    snapshot.status.failurePhase === 'install' &&
    snapshot.status.version?.trim() === targetVersion
  ) {
    return snapshot.status
  }
  return null
}

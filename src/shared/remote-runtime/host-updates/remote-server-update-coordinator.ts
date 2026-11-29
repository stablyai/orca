import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdaterSnapshot
} from '../host-catalog/remote-server-update'
import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateCheckOptions } from '../../updater/update-status-types'
import {
  DEFAULT_REMOTE_SERVER_UPDATE_TIMING,
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTiming,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'
import {
  downloadRemoteServerUpdate,
  installRemoteServerUpdate
} from './remote-server-update-stages'
import {
  getRemoteServerNewerThanClientVersion,
  isComparableAppVersion,
  noOfferReport
} from './remote-server-version-skew'
import { pollRemoteServerUpdater } from './remote-server-updater-polling'

export type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase,
  RemoteServerUpdateRunOptions,
  RemoteServerUpdateTiming,
  RemoteServerUpdateTransport
} from './remote-server-update-entry'
export { DEFAULT_REMOTE_SERVER_UPDATE_TIMING } from './remote-server-update-entry'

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

export async function inspectRemoteServerUpdate(
  environment: PublicKnownRuntimeEnvironment,
  clientVersion: string,
  transport: RemoteServerUpdateTransport,
  checkOptions?: UpdateCheckOptions,
  timing: RemoteServerUpdateTiming = DEFAULT_REMOTE_SERVER_UPDATE_TIMING
): Promise<RemoteServerUpdateEntry> {
  const base = checkingRemoteServerUpdateEntry(environment)
  let status: RuntimeStatus
  try {
    status = await transport.getRuntimeStatus(environment.id, 10_000)
  } catch (error) {
    return {
      ...base,
      phase: 'offline',
      error: error instanceof Error ? error.message : String(error)
    }
  }

  const currentVersion = status.appVersion?.trim() || null
  const supportsRemoteUpdate = status.capabilities?.includes(REMOTE_SERVER_UPDATE_CAPABILITY)
  const support = status.remoteUpdateSupport ?? null
  const versionComparable =
    isComparableAppVersion(currentVersion) && isComparableAppVersion(clientVersion)
  const outdated = versionComparable && compareAppVersions(currentVersion, clientVersion) < 0
  // A newer server is not heading to this app's version; offering it would read as a downgrade.
  const comparedTarget =
    getRemoteServerNewerThanClientVersion({ currentVersion, clientVersion }) === null
      ? clientVersion
      : currentVersion
  const statusFields = {
    currentVersion,
    clientVersion,
    runtimeId: status.runtimeId,
    liveTabCount: status.liveTabCount,
    liveLeafCount: status.liveLeafCount,
    support
  }

  if (!supportsRemoteUpdate || !support?.automatic) {
    return {
      ...base,
      ...statusFields,
      phase: versionComparable && !outdated ? 'unverified' : 'manual',
      targetVersion: versionComparable ? comparedTarget : null
    }
  }

  // Without a check that ran, an older server keeps its Update action and the rest state parity.
  const passive: RemoteServerUpdateEntry = {
    ...base,
    ...statusFields,
    phase: versionComparable && !outdated ? 'unverified' : 'available',
    targetVersion: comparedTarget,
    hostReport: null
  }
  if (!checkOptions) {
    return passive
  }
  try {
    const reply = await transport.check(environment.id, checkOptions)
    // Only a check that answered "checking" reports a result; polling ends on any other state.
    const checked =
      reply.status.state === 'checking'
        ? await pollRemoteServerUpdater(
            environment.id,
            transport,
            timing,
            (snapshot) => snapshot.status.state !== 'checking',
            () => undefined
          )
        : null
    if (checked?.status.state === 'available') {
      return { ...passive, phase: 'available', targetVersion: checked.status.version }
    }
    if (checked?.status.state === 'not-available') {
      // The server's own status after its check, not proof this app's version is the newest.
      return { ...passive, phase: 'unverified', hostReport: noOfferReport(checked.status) }
    }
    return passive
  } catch (error) {
    return {
      ...passive,
      phase: 'failed',
      targetVersion: null,
      error: describeRemoteServerUpdateError(transport, error)
    }
  }
}

/** A refresh without a check keeps the last report while the same server process still runs. */
export function keepHostReport(
  prior: RemoteServerUpdateEntry | undefined,
  next: RemoteServerUpdateEntry
): RemoteServerUpdateEntry {
  return prior?.hostReport &&
    next.phase === 'unverified' &&
    prior.runtimeId === next.runtimeId &&
    prior.currentVersion === next.currentVersion
    ? { ...next, hostReport: prior.hostReport }
    : next
}

export async function runRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions = {}
): Promise<RemoteServerUpdateEntry> {
  let from: RemoteServerUpdaterSnapshot
  try {
    from = await transport.getUpdaterStatus(entry.environmentId, 10_000)
    // The row describes one server process; a restart since then makes its offer stale.
    if (entry.runtimeId && from.runtimeId !== entry.runtimeId) {
      throw new Error('remote_update_runtime_changed')
    }
    // Another version already downloading is the server's own work: report it, never check over it.
    if (from.status.state === 'downloading' && from.status.version !== entry.targetVersion) {
      throw new Error('remote_update_busy')
    }
  } catch (error) {
    const failed: RemoteServerUpdateEntry = {
      ...entry,
      phase: 'failed',
      progress: null,
      error: describeRemoteServerUpdateError(transport, error)
    }
    onProgress(failed)
    return failed
  }
  // Follow a download of exactly this row's target instead of checking over it.
  const owned =
    (from.status.state === 'downloading' || from.status.state === 'downloaded') &&
    from.status.version === entry.targetVersion
  const downloaded = await downloadRemoteServerUpdate(entry, transport, onProgress, {
    ...options,
    ...(owned ? { from } : {})
  })
  if (downloaded.phase !== 'downloaded') {
    return downloaded
  }
  return installRemoteServerUpdate(downloaded, transport, onProgress, options)
}

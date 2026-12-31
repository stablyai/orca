import { isValidAppVersion } from '../../app-lifecycle/identity/app-version'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../host-catalog/remote-server-update'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateCheckOptions } from '../../updater/update-status-types'
import { publishesServerBuild } from '../../updater/release-channel'
import { checkingRemoteServerUpdateEntry } from './remote-server-update-checking-entry'
import {
  DEFAULT_REMOTE_SERVER_UPDATE_TIMING,
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTiming,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'
import {
  inspectManagedRemoteServerUpdate,
  managedOverSshTransport,
  runManagedRemoteServerUpdate
} from './remote-server-managed-update'
import {
  downloadRemoteServerUpdate,
  installRemoteServerUpdate
} from './remote-server-update-stages'
import {
  getRemoteServerNewerThanClientVersion,
  isRemoteServerOlderThanClientVersion,
  restingRemoteServerVersion
} from './remote-server-version-skew'
import {
  pollRemoteServerUpdater,
  RemoteServerUpdaterStatusError
} from './remote-server-updater-polling'
import { errorMessage } from '../../errors/error-message'
import { isRuntimeServerTooOld } from '../../execution-host/runtime-execution-host-health'

export type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase,
  RemoteServerUpdateTransport
} from './remote-server-update-entry'
export { isRemoteServerBatchUpdatable } from './remote-server-update-entry'
export { checkingRemoteServerUpdateEntry }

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
      error: errorMessage(error)
    }
  }

  const currentVersion = status.appVersion?.trim() || null
  const supportsRemoteUpdate = status.capabilities?.includes(REMOTE_SERVER_UPDATE_CAPABILITY)
  const support = status.remoteUpdateSupport ?? null
  const versionComparable =
    currentVersion !== null && isValidAppVersion(currentVersion) && isValidAppVersion(clientVersion)
  const outdated = isRemoteServerOlderThanClientVersion(currentVersion, clientVersion)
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
    support,
    serverTooOld: isRuntimeServerTooOld({ status, checkedAt: 0 }),
    isLinuxOrcad:
      status.hostPlatform === 'linux' && support?.installMode === 'unsupported-headless-serve'
  }

  if (!supportsRemoteUpdate || !support?.automatic) {
    const unmanaged: RemoteServerUpdateEntry = {
      ...base,
      ...statusFields,
      ...restingRemoteServerVersion({ currentVersion, clientVersion })
    }
    // Release-feed options don't apply: the SSH path always deploys this desktop's bundled build.
    const managed = managedOverSshTransport(base, transport)
    return (
      (managed &&
        unmanaged.phase === 'manual' &&
        (await inspectManagedRemoteServerUpdate(unmanaged, managed))) ||
      unmanaged
    )
  }

  if (checkOptions) {
    try {
      const first = await transport.check(environment.id, checkOptions)
      if (first.status.state === 'error') {
        throw new RemoteServerUpdaterStatusError(first.status)
      }
      const checked =
        first.status.state === 'checking'
          ? await pollRemoteServerUpdater(
              environment.id,
              transport,
              timing,
              (snapshot) => snapshot.status.state !== 'checking',
              () => undefined
            )
          : first
      if (
        checked.status.state === 'available' ||
        checked.status.state === 'downloading' ||
        checked.status.state === 'downloaded'
      ) {
        return {
          ...base,
          ...statusFields,
          phase: 'available',
          targetVersion: checked.status.version
        }
      }
      return {
        ...base,
        ...statusFields,
        phase: 'current',
        targetVersion: currentVersion
      }
    } catch (error) {
      return {
        ...base,
        ...statusFields,
        phase: 'failed',
        targetVersion: null,
        error: describeRemoteServerUpdateError(transport, error)
      }
    }
  }

  if (versionComparable && !outdated) {
    return { ...base, ...statusFields, phase: 'current', targetVersion: comparedTarget }
  }
  // The host's updater refuses targets with no server build; SSH deploys the bundled build instead.
  if (!managedOverSshTransport(base, transport) && !publishesServerBuild(clientVersion)) {
    return versionComparable && !statusFields.serverTooOld
      ? { ...base, ...statusFields, phase: 'current', targetVersion: currentVersion }
      : { ...base, ...statusFields, phase: 'manual', targetVersion: null }
  }
  return { ...base, ...statusFields, phase: 'available', targetVersion: comparedTarget }
}

export async function runRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions = {}
): Promise<RemoteServerUpdateEntry> {
  const managed = managedOverSshTransport(entry, transport)
  if (managed) {
    return runManagedRemoteServerUpdate(entry, managed, onProgress, options)
  }
  const downloaded = await downloadRemoteServerUpdate(entry, transport, onProgress, options)
  if (downloaded.phase !== 'downloaded') {
    return downloaded
  }
  return installRemoteServerUpdate(downloaded, transport, onProgress, options)
}

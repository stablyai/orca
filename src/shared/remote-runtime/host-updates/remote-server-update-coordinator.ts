import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../host-catalog/remote-server-update'
import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateCheckOptions } from '../../updater/update-status-types'
import {
  DEFAULT_REMOTE_SERVER_UPDATE_TIMING,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTiming,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'
import {
  checkServerUpdater,
  downloadRemoteServerUpdate,
  installRemoteServerUpdate,
  settleCheckError
} from './remote-server-update-stages'
import {
  classifyRemoteServerCheck,
  getCheckChannel,
  getRemoteServerParity
} from './remote-server-update-report'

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

  const support = status.remoteUpdateSupport ?? null
  const automatic = Boolean(
    status.capabilities?.includes(REMOTE_SERVER_UPDATE_CAPABILITY) && support?.automatic
  )
  const entry: RemoteServerUpdateEntry = {
    ...base,
    currentVersion: status.appVersion?.trim() || null,
    clientVersion,
    runtimeId: status.runtimeId,
    liveTabCount: status.liveTabCount,
    liveLeafCount: status.liveLeafCount,
    support,
    hostReport: null
  }

  // Without this request's check, only parity is known: never an offer or "up to date".
  if (!automatic || !checkOptions) {
    const parity = getRemoteServerParity(entry)
    const manual = !automatic && (parity === 'older' || parity === 'unknown')
    return {
      ...entry,
      phase: manual ? 'manual' : 'unverified',
      targetVersion: manual && parity === 'older' ? clientVersion : null
    }
  }

  try {
    const checked = await checkServerUpdater(environment.id, transport, checkOptions, timing)
    return {
      ...entry,
      ...classifyRemoteServerCheck(checked.status, getCheckChannel(checkOptions), {
        currentVersion: entry.currentVersion,
        clientVersion
      })
    }
  } catch (error) {
    return settleCheckError(entry, error, transport)
  }
}

export async function runRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions = {}
): Promise<RemoteServerUpdateEntry> {
  // Desktop shows what the server's updater said when it offers nothing; it is not a failure.
  const downloaded = await downloadRemoteServerUpdate(entry, transport, onProgress, {
    ...options,
    settleWithoutOffer: true
  })
  if (downloaded.phase !== 'downloaded') {
    return downloaded
  }
  return installRemoteServerUpdate(downloaded, transport, onProgress, options)
}

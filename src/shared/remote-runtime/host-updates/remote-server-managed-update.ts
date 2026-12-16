import {
  orcadManagedStatusOffersUpdate,
  orcadUpdateAnywayConfirmation
} from '../orcad-lifecycle/orcad-managed-runtime'
import {
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'

type ManagedTransport = RemoteServerUpdateTransport &
  Required<Pick<RemoteServerUpdateTransport, 'getManagedStatus' | 'updateManaged'>>

/** This desktop updates the server over SSH, so the host's own updater is never used. */
export function managedOverSshTransport(
  entry: Pick<RemoteServerUpdateEntry, 'managedOverSsh'>,
  transport: RemoteServerUpdateTransport
): ManagedTransport | null {
  const { getManagedStatus, updateManaged } = transport
  return entry.managedOverSsh && getManagedStatus && updateManaged
    ? { ...transport, getManagedStatus, updateManaged }
    : null
}

/** 'available' exactly when the server row would offer Update; null keeps the row's manual help. */
export async function inspectManagedRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport
): Promise<RemoteServerUpdateEntry | null> {
  const reason = entry.support?.reason
  if (reason === 'updates-disabled-by-policy' || reason === 'disabled-by-host-policy') {
    return null
  }
  try {
    const status = await transport.getManagedStatus(entry.environmentId)
    return orcadManagedStatusOffersUpdate(status)
      ? { ...entry, phase: 'available', targetVersion: entry.clientVersion ?? null }
      : null
  } catch (error) {
    return {
      ...entry,
      phase: 'failed',
      error: describeRemoteServerUpdateError(transport, error)
    }
  }
}

export async function runManagedRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions
): Promise<RemoteServerUpdateEntry> {
  const restarting: RemoteServerUpdateEntry = {
    ...entry,
    phase: 'restarting',
    progress: null,
    error: null,
    updateAnyway: undefined
  }
  onProgress(restarting)
  const finish = (next: RemoteServerUpdateEntry): RemoteServerUpdateEntry => {
    onProgress(next)
    return next
  }
  const id = entry.environmentId
  const pastLiveTerminals = options.pastLiveTerminals
  try {
    // The build the user saw running; Update anyway is refused if the host moved past it.
    const incumbentVersion = pastLiveTerminals
      ? null
      : (await transport.getManagedStatus(id)).activeVersion
    const result = await transport.updateManaged(id, pastLiveTerminals)
    if (result.outcome === 'already-current') {
      return finish({ ...restarting, phase: 'current' })
    }
    if (result.outcome !== 'deferred') {
      const status = await transport.getRuntimeStatus(id, 10_000, { force: true }).catch(() => null)
      return finish({
        ...restarting,
        phase: 'updated',
        currentVersion: status?.appVersion?.trim() || entry.targetVersion,
        runtimeId: status?.runtimeId ?? entry.runtimeId
      })
    }
    const forceable = pastLiveTerminals ? null : orcadUpdateAnywayConfirmation(result)
    const error = transport.describeManagedOutcome?.(result, forceable !== null) ?? result.reason
    if (forceable) {
      return finish({
        ...restarting,
        phase: 'available',
        error,
        updateAnyway: {
          incumbentVersion,
          ...(forceable === 'uncounted' ? { uncounted: true as const } : {})
        }
      })
    }
    return finish({ ...restarting, phase: 'failed', error })
  } catch (error) {
    return finish({
      ...restarting,
      phase: 'failed',
      error: describeRemoteServerUpdateError(transport, error)
    })
  }
}

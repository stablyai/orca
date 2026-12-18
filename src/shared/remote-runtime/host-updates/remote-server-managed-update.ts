import {
  orcadManagedStatusOffersUpdate,
  orcadUpdateAnywayConfirmation
} from '../orcad-lifecycle/orcad-managed-runtime'
import type { OrcadManagedDeferral } from '../orcad-lifecycle/orcad-managed-runtime'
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

/** Held for terminals Update anyway can pass, so only the row's own confirmation runs it; else null. */
function heldForTerminals(
  entry: RemoteServerUpdateEntry,
  deferral: OrcadManagedDeferral,
  incumbentVersion: string | null,
  transport: ManagedTransport
): RemoteServerUpdateEntry | null {
  const forceable = orcadUpdateAnywayConfirmation(deferral)
  if (!forceable) {
    return null
  }
  return {
    ...entry,
    phase: 'available',
    error: transport.describeManagedOutcome?.(deferral, true) ?? deferral.reason,
    updateAnyway: {
      incumbentVersion,
      ...(forceable === 'uncounted' ? { uncounted: true as const } : {})
    }
  }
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
    // A stored hold can be hours old; Update anyway comes only from this desktop's fresh attempt.
    return orcadManagedStatusOffersUpdate(status)
      ? {
          ...entry,
          phase: 'available',
          targetVersion: entry.clientVersion ?? null,
          managedOffer: status.updateOffer
        }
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
    const offer = entry.managedOffer ?? (await transport.getManagedStatus(id)).updateOffer
    if (!offer) {
      throw new Error('Check for updates again before updating this server.')
    }
    const incumbentVersion = offer.incumbentVersion
    const result = await transport.updateManaged(id, pastLiveTerminals, offer)
    if (result.outcome !== 'deferred') {
      // Already current can mean another desktop updated the host since this row was checked.
      const status = await transport.getRuntimeStatus(id, 10_000, { force: true }).catch(() => null)
      return finish({
        ...restarting,
        phase: result.outcome === 'already-current' ? 'current' : 'updated',
        currentVersion: status?.appVersion?.trim() || entry.targetVersion,
        runtimeId: status?.runtimeId ?? entry.runtimeId
      })
    }
    const held = pastLiveTerminals
      ? null
      : heldForTerminals(restarting, result, incumbentVersion, transport)
    return finish(
      held ?? {
        ...restarting,
        phase: 'failed',
        error: transport.describeManagedOutcome?.(result, false) ?? result.reason
      }
    )
  } catch (error) {
    return finish({
      ...restarting,
      phase: 'failed',
      error: describeRemoteServerUpdateError(transport, error)
    })
  }
}

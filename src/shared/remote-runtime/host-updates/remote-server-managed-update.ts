import {
  isOrcadUpdateChatsDeferral,
  orcadManagedStatusOffersUpdate,
  orcadUpdateAnywayConfirmation,
  orcadUpdateConsent
} from '../orcad-lifecycle/orcad-managed-runtime'
import type { OrcadManagedDeferral } from '../orcad-lifecycle/orcad-managed-runtime'
import {
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'
import { restingRemoteServerVersion } from './remote-server-version-skew'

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

/** Only the row's own confirmation can accept an update warning. */
function heldForConfirmation(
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
    updateAnyway: orcadUpdateConsent(incumbentVersion, forceable)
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
      ? { ...entry, phase: 'available', targetVersion: entry.clientVersion ?? null }
      : null
  } catch (error) {
    return {
      ...entry,
      phase: 'failed',
      error: describeRemoteServerUpdateError(transport, error),
      managedCheckFailed: true
    }
  }
}

/** Repeats a failed check, so a server the user rolled back rests instead of updating again. */
async function recheckManagedRemoteServer(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport
): Promise<RemoteServerUpdateEntry> {
  const unchecked = { ...entry, error: null, managedCheckFailed: undefined }
  const inspected = await inspectManagedRemoteServerUpdate(unchecked, transport)
  if (inspected) {
    return inspected
  }
  // The host may have been updated, by its reconnect or another desktop, since the failed check.
  const status = await transport
    .getRuntimeStatus(entry.environmentId, 10_000, { force: true })
    .catch(() => null)
  const currentVersion = status?.appVersion?.trim() || entry.currentVersion
  return {
    ...unchecked,
    currentVersion,
    runtimeId: status?.runtimeId ?? entry.runtimeId,
    ...restingRemoteServerVersion({ currentVersion, clientVersion: entry.clientVersion })
  }
}

export async function runManagedRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions
): Promise<RemoteServerUpdateEntry> {
  if (entry.managedCheckFailed) {
    onProgress({ ...entry, phase: 'checking-update', error: null })
    const checked = await recheckManagedRemoteServer(entry, transport)
    if (checked.phase !== 'available') {
      onProgress(checked)
      return checked
    }
    entry = checked
  }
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
      : heldForConfirmation(restarting, result, incumbentVersion, transport)
    return finish(
      held ?? {
        ...restarting,
        phase: isOrcadUpdateChatsDeferral(result.code) ? 'available' : 'failed',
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

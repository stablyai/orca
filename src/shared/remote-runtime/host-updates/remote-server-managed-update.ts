import {
  isOrcadUpdateChatsDeferral,
  orcadManagedStatusOffersUpdate,
  orcadUpdateAnywayConfirmation,
  orcadUpdateConsent
} from '../orcad-lifecycle/orcad-managed-runtime'
import type {
  OrcadManagedDeferral,
  OrcadManagedRuntimeStatus
} from '../orcad-lifecycle/orcad-managed-runtime'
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

type ManagedCheck = {
  /** 'available' exactly when the server row would offer Update; null keeps the row's manual help. */
  entry: RemoteServerUpdateEntry | null
  status?: OrcadManagedRuntimeStatus
}

async function checkManagedRemoteServer(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport
): Promise<ManagedCheck> {
  const reason = entry.support?.reason
  if (reason === 'updates-disabled-by-policy' || reason === 'disabled-by-host-policy') {
    return { entry: null }
  }
  try {
    const status = await transport.getManagedStatus(entry.environmentId)
    // A stored hold can be hours old; Update anyway comes only from this desktop's fresh attempt.
    return {
      status,
      entry: orcadManagedStatusOffersUpdate(status)
        ? {
            ...entry,
            phase: 'available',
            targetVersion: entry.clientVersion ?? null,
            managedOffer: status.updateOffer
          }
        : null
    }
  } catch (error) {
    return {
      entry: {
        ...entry,
        phase: 'failed',
        error: describeRemoteServerUpdateError(transport, error),
        managedCheckFailed: true
      }
    }
  }
}

export async function inspectManagedRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport
): Promise<RemoteServerUpdateEntry | null> {
  return (await checkManagedRemoteServer(entry, transport)).entry
}

/** Repeats a failed check, so a server the user rolled back rests instead of updating again. */
async function recheckManagedRemoteServer(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport
): Promise<ManagedCheck & { entry: RemoteServerUpdateEntry }> {
  const unchecked = { ...entry, error: null, managedCheckFailed: undefined }
  const checked = await checkManagedRemoteServer(unchecked, transport)
  if (checked.entry) {
    return { status: checked.status, entry: checked.entry }
  }
  // The host may have been updated, by its reconnect or another desktop, since the failed check.
  const runtime = await transport
    .getRuntimeStatus(entry.environmentId, 10_000, { force: true })
    .catch(() => null)
  const currentVersion = runtime?.appVersion?.trim() || entry.currentVersion
  return {
    entry: {
      ...unchecked,
      currentVersion,
      runtimeId: runtime?.runtimeId ?? entry.runtimeId,
      ...restingRemoteServerVersion({ currentVersion, clientVersion: entry.clientVersion })
    }
  }
}

export async function runManagedRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: ManagedTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions
): Promise<RemoteServerUpdateEntry> {
  let managedStatus: OrcadManagedRuntimeStatus | undefined
  if (entry.managedCheckFailed) {
    onProgress({ ...entry, phase: 'checking-update', error: null })
    const checked = await recheckManagedRemoteServer(entry, transport)
    if (checked.entry.phase !== 'available') {
      onProgress(checked.entry)
      return checked.entry
    }
    entry = checked.entry
    managedStatus = checked.status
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
    const offer = entry.managedOffer
    const incumbentVersion =
      offer || pastLiveTerminals
        ? (offer?.incumbentVersion ?? null)
        : (managedStatus ?? (await transport.getManagedStatus(id))).activeVersion
    const result = await transport.updateManaged(id, pastLiveTerminals, offer)
    if (result.outcome !== 'deferred') {
      if (result.forwardingRepairPending) {
        return finish({ ...restarting, phase: 'failed', error: result.forwardingRepairPending })
      }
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

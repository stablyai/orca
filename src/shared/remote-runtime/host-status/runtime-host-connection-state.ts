import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { isRuntimeWorkspaceWindowClosed } from '../session-graph/runtime-workspace-window-availability'
import { runtimeHostContactFromSnapshot } from './runtime-host-contact'
import type { RuntimeHostStatusSnapshot } from './runtime-host-status'

export type RuntimeHostConnectionState =
  | 'connected'
  | 'runtime-unavailable'
  | 'workspace-window-closed'
  | 'checking'
  | 'reconnecting'
  | 'disconnected'

export type RuntimeHostTransportState = 'connected' | 'checking' | 'disconnected'

export function runtimeHostConnectionState({
  hasStatusEntry,
  status,
  transportStatus = 'disconnected',
  remoteControl = null
}: {
  hasStatusEntry: boolean
  status: RuntimeStatus | null | undefined
  transportStatus?: RuntimeHostTransportState
  remoteControl?: RuntimeStatus['remoteControl'] | null
}): RuntimeHostConnectionState {
  if (!hasStatusEntry) {
    return 'checking'
  }
  const transportState =
    remoteControl?.state === 'ready'
      ? 'connected'
      : remoteControl?.state === 'awaiting_ready' ||
          remoteControl?.state === 'awaiting_authenticated' ||
          remoteControl?.state === 'reconnecting'
        ? 'checking'
        : remoteControl?.state === 'closed'
          ? 'disconnected'
          : transportStatus
  const statusRemoteControl = status?.remoteControl ?? remoteControl
  if (statusRemoteControl?.state === 'reconnecting') {
    return 'reconnecting'
  }
  if (!status) {
    if (transportState === 'connected') {
      return 'runtime-unavailable'
    }
    return transportState === 'checking' ? 'checking' : 'disconnected'
  }
  if (statusRemoteControl?.state === 'closed') {
    return 'disconnected'
  }
  if (statusRemoteControl && statusRemoteControl.state !== 'ready') {
    return 'checking'
  }
  if (isRuntimeWorkspaceWindowClosed(status)) {
    return 'workspace-window-closed'
  }
  return 'connected'
}

export function isConnectedRuntimeHostState(state: RuntimeHostConnectionState): boolean {
  return (
    state === 'connected' || state === 'runtime-unavailable' || state === 'workspace-window-closed'
  )
}

export type HostStatus = 'connected' | 'disconnected' | 'connecting'

export function runtimeStatusForOverall(state: RuntimeHostConnectionState): HostStatus {
  switch (state) {
    case 'connected':
    case 'runtime-unavailable':
    case 'workspace-window-closed':
      return 'connected'
    case 'checking':
    case 'reconnecting':
      return 'connecting'
    case 'disconnected':
      return 'disconnected'
  }
}

/** The same derivation, read straight off a recorded status entry. */
export function runtimeHostConnectionStateForEntry(
  entry:
    | {
        status: RuntimeStatus | null
        remoteControl?: RuntimeStatus['remoteControl'] | null
        snapshot?: RuntimeHostStatusSnapshot
      }
    | null
    | undefined
): RuntimeHostConnectionState {
  const snapshot = entry?.snapshot
  if (snapshot) {
    // Name nonverified contact outcomes once so readers choose an arm instead of guessing from null snapshot fields.
    const contact = runtimeHostContactFromSnapshot(snapshot, entry?.status ?? null)
    if (contact.verdict === 'retired' || contact.verdict === 'refused') {
      return 'disconnected'
    }
    if (contact.verdict === 'unverifiable') {
      if (contact.reason === 'transport-down') {
        return 'reconnecting'
      }
      if (contact.reason === 'checking') {
        return 'checking'
      }
      if (contact.reason === 'probe-failed') {
        return 'runtime-unavailable'
      }
    }
  }
  return runtimeHostConnectionState({
    hasStatusEntry: Boolean(entry),
    status: entry?.status ?? null,
    // Connecting is ongoing negotiation; unknown is never attempted and may remain so permanently. Calling unknown checking hides Connect and pins the spinner forever.
    ...(snapshot?.transport === 'connecting' ? { transportStatus: 'checking' as const } : {}),
    remoteControl: entry?.remoteControl ?? entry?.status?.remoteControl ?? null
  })
}

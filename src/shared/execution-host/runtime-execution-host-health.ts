import {
  evaluateRuntimeStatusCompat,
  type RuntimeCompatVerdict
} from '../remote-runtime/protocol/protocol-compat'
import {
  isRuntimeHostPairingRefused,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../remote-runtime/session-graph/runtime-session-contracts'
import type { ExecutionHostHealth } from './execution-host-health'

export function runtimeCompatibility(
  status: RuntimeStatus | null | undefined
): RuntimeCompatVerdict | null {
  if (!status) {
    return null
  }
  return evaluateRuntimeStatusCompat(status)
}

/** An old server that takes updates from a paired app, through the server update window. */
export function isOldServerUpdatableFromHere(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const verdict = runtimeCompatibility(lastVerifiedRuntimeStatus(entry))
  return verdict?.kind === 'blocked' && verdict.updatableFromHere === true
}

/** True until it answers as a newer one; a server that was disconnected or refuses us has another problem. */
export function isRuntimeServerTooOld(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const verdict = runtimeCompatibility(lastVerifiedRuntimeStatus(entry))
  const tooOld = verdict?.kind === 'blocked' && verdict.reason === 'server-too-old'
  return tooOld && !entry?.snapshot?.retired && !isRuntimeHostPairingRefused(entry)
}

export function runtimeHealth(
  status: RuntimeStatus | null | undefined,
  compatibility: RuntimeCompatVerdict | null,
  remoteControl: RuntimeStatus['remoteControl'] | null | undefined
): ExecutionHostHealth {
  // Without live status, only ready shared control proves server reachability.
  if (!status) {
    return remoteControl?.state === 'ready' ? 'available' : 'disconnected'
  }
  if (!compatibility) {
    return 'available'
  }
  return compatibility.kind === 'blocked' ? 'blocked' : 'available'
}

export function runtimeControlHealth(
  remoteControl: RuntimeStatus['remoteControl'] | null | undefined
): ExecutionHostHealth | null {
  switch (remoteControl?.state) {
    case 'awaiting_authenticated':
    case 'awaiting_ready':
    case 'reconnecting':
      return 'connecting'
    case 'closed':
      return remoteControl.lastError ? 'error' : 'disconnected'
    case 'ready':
      return null
    case undefined:
      return null
  }
}

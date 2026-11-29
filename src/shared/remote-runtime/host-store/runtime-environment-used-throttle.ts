import type {
  EnvironmentStoreCommand,
  EnvironmentStoreSuccess
} from './runtime-environment-store-worker-protocol'

// Throttle lastUsedAt: per-RPC secure-file/Windows ACL rewrites and worker IPC flood main; coarse freshness is enough.
export const LAST_USED_PERSIST_INTERVAL_MS = 60_000

const MAX_THROTTLE_ENTRIES = 256

type MarkEnvironmentUsedCommand = Extract<
  EnvironmentStoreCommand,
  { operation: 'markEnvironmentUsed' }
>

type MarkEnvironmentUsedArgs = MarkEnvironmentUsedCommand['args'][2]

type ThrottleEntry = {
  lastMarkedAt: number
  /** Recorded without a pairingDeviceToken, where the worker always treats runtimeId as authoritative. */
  runtimeId: string | null
  /** Recorded together with pairingDeviceToken, because stale tokens are ignored by the worker. */
  tokenizedRuntimeId: string | null
  pairedDeviceId: string | undefined
  pairingDeviceToken: string | undefined
}

export type MarkEnvironmentUsedReservation = {
  key: string
  entry: ThrottleEntry
}

const throttleEntries = new Map<string, ThrottleEntry>()

export function reserveMarkEnvironmentUsedDispatch(
  userDataPath: string,
  selector: string,
  args: MarkEnvironmentUsedArgs = {}
): { throttled: true } | { throttled: false; reservation: MarkEnvironmentUsedReservation | null } {
  const now = args.now ?? Date.now()
  if (!Number.isFinite(now)) {
    return { throttled: false, reservation: null }
  }
  const key = `${userDataPath}\0${selector}`
  const existing = throttleEntries.get(key)
  const incomingRuntimeId = args.runtimeId ?? null
  const hasToken = args.pairingDeviceToken !== undefined
  const hasPairedDeviceUpdate = hasToken && args.pairedDeviceId != null

  if (
    existing !== undefined &&
    now >= existing.lastMarkedAt &&
    now - existing.lastMarkedAt < LAST_USED_PERSIST_INTERVAL_MS
  ) {
    const runtimeIdCovered =
      incomingRuntimeId === null ||
      incomingRuntimeId === existing.runtimeId ||
      (hasToken &&
        args.pairingDeviceToken === existing.pairingDeviceToken &&
        incomingRuntimeId === existing.tokenizedRuntimeId)
    const pairedDeviceCovered =
      !hasPairedDeviceUpdate ||
      (args.pairedDeviceId === existing.pairedDeviceId &&
        args.pairingDeviceToken === existing.pairingDeviceToken)
    if (runtimeIdCovered && pairedDeviceCovered) {
      return { throttled: true }
    }
  }

  const carryForward = existing !== undefined && now >= existing.lastMarkedAt
  const sameToken =
    carryForward && (!hasToken || args.pairingDeviceToken === existing.pairingDeviceToken)
  const nextEntry: ThrottleEntry = {
    lastMarkedAt: now,
    runtimeId: !hasToken
      ? (incomingRuntimeId ?? (carryForward ? existing.runtimeId : null))
      : carryForward
        ? existing.runtimeId
        : null,
    tokenizedRuntimeId: hasToken
      ? (incomingRuntimeId ?? (sameToken ? existing.tokenizedRuntimeId : null))
      : carryForward
        ? existing.tokenizedRuntimeId
        : null,
    pairedDeviceId: hasPairedDeviceUpdate
      ? args.pairedDeviceId
      : sameToken
        ? existing.pairedDeviceId
        : undefined,
    pairingDeviceToken: hasToken
      ? args.pairingDeviceToken
      : carryForward
        ? existing.pairingDeviceToken
        : undefined
  }

  if (throttleEntries.size >= MAX_THROTTLE_ENTRIES && !throttleEntries.has(key)) {
    const oldest = throttleEntries.keys().next().value
    if (oldest !== undefined) {
      throttleEntries.delete(oldest)
    }
  }
  throttleEntries.set(key, nextEntry)
  return { throttled: false, reservation: { key, entry: nextEntry } }
}

export function releaseMarkEnvironmentUsedReservation(
  reservation: MarkEnvironmentUsedReservation | null
): void {
  if (reservation && throttleEntries.get(reservation.key) === reservation.entry) {
    throttleEntries.delete(reservation.key)
  }
}

export function clearMarkEnvironmentUsedThrottle(): void {
  throttleEntries.clear()
}

export function submitEnvironmentStoreMutation(
  command: EnvironmentStoreCommand,
  clearReadCaches: () => void,
  enqueue: () => Promise<EnvironmentStoreSuccess>
): Promise<EnvironmentStoreSuccess> {
  if (command.operation !== 'markEnvironmentUsed') {
    clearReadCaches()
    clearMarkEnvironmentUsedThrottle()
    return enqueue()
  }
  const reserved = reserveMarkEnvironmentUsedDispatch(...command.args)
  if (reserved.throttled) {
    return Promise.resolve({ operation: 'markEnvironmentUsed', value: undefined })
  }
  return enqueue().catch((error: unknown) => {
    releaseMarkEnvironmentUsedReservation(reserved.reservation)
    throw error
  })
}

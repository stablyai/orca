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

type ThrottleSnapshot = {
  lastMarkedAt: number
  /** Recorded without a pairingDeviceToken, where the worker always treats runtimeId as authoritative. */
  runtimeId: string | null
  /** Recorded together with pairingDeviceToken, because stale tokens are ignored by the worker. */
  tokenizedRuntimeId: string | null
  hostPlatform: NodeJS.Platform | undefined
  pairedDeviceId: string | undefined
  /** `string` = persisted id, `null` = explicitly cleared, `undefined` = unknown/untouched. */
  installationId: string | null | undefined
  pairingDeviceToken: string | undefined
}

type NormalizedArgs = {
  now: number
  runtimeId: string | null
  hasToken: boolean
  hostPlatform: NodeJS.Platform | undefined
  pairedDeviceId: string | undefined
  installationId: string | null | undefined
  pairingDeviceToken: string | undefined
  clearOnly: boolean
}

type PendingDispatch = {
  args: NormalizedArgs
  promise: Promise<EnvironmentStoreSuccess>
}

type ThrottleEntry = {
  confirmed: ThrottleSnapshot | null
  pending: PendingDispatch[]
}

const MARK_USED_SUCCESS: EnvironmentStoreSuccess = {
  operation: 'markEnvironmentUsed',
  value: undefined
}

const throttleEntries = new Map<string, ThrottleEntry>()
let throttleGeneration = 0

function normalizeArgs(args: MarkEnvironmentUsedArgs = {}): NormalizedArgs | null {
  const now = args.now ?? Date.now()
  if (!Number.isFinite(now)) {
    return null
  }
  return {
    now,
    runtimeId: args.runtimeId ?? null,
    hasToken: args.pairingDeviceToken !== undefined,
    hostPlatform: args.hostPlatform,
    pairedDeviceId: args.pairedDeviceId,
    installationId:
      args.installationId === null
        ? null
        : typeof args.installationId === 'string'
          ? args.installationId.trim() || undefined
          : undefined,
    pairingDeviceToken: args.pairingDeviceToken,
    clearOnly: isInstallationClearOnly(args)
  }
}

export function isInstallationClearOnly(args: NonNullable<MarkEnvironmentUsedArgs>): boolean {
  return (
    args.installationId === null &&
    args.runtimeId === undefined &&
    args.pairedDeviceId === undefined &&
    args.hostPlatform === undefined
  )
}

function applyUpdate(base: ThrottleSnapshot | null, incoming: NormalizedArgs): ThrottleSnapshot {
  const carryForward = base !== null && incoming.now >= base.lastMarkedAt
  const sameToken =
    carryForward && (!incoming.hasToken || incoming.pairingDeviceToken === base.pairingDeviceToken)
  const hasPairedDeviceUpdate = incoming.hasToken && incoming.pairedDeviceId != null
  const hasInstallationUpdate = incoming.hasToken && incoming.installationId !== undefined

  let runtimeId: string | null
  let tokenizedRuntimeId: string | null
  if (incoming.runtimeId !== null) {
    if (!incoming.hasToken) {
      runtimeId = incoming.runtimeId
      tokenizedRuntimeId =
        carryForward && base.tokenizedRuntimeId === incoming.runtimeId
          ? base.tokenizedRuntimeId
          : null
    } else {
      tokenizedRuntimeId = incoming.runtimeId
      runtimeId = carryForward && base.runtimeId === incoming.runtimeId ? base.runtimeId : null
    }
  } else {
    runtimeId = carryForward ? base.runtimeId : null
    tokenizedRuntimeId = sameToken ? base.tokenizedRuntimeId : null
  }

  return {
    lastMarkedAt: incoming.clearOnly
      ? (base?.lastMarkedAt ?? Number.NEGATIVE_INFINITY)
      : incoming.now,
    runtimeId,
    tokenizedRuntimeId,
    hostPlatform:
      incoming.hasToken && incoming.hostPlatform !== undefined
        ? incoming.hostPlatform
        : sameToken
          ? base.hostPlatform
          : undefined,
    pairedDeviceId: hasPairedDeviceUpdate
      ? incoming.pairedDeviceId
      : sameToken
        ? base.pairedDeviceId
        : undefined,
    installationId: hasInstallationUpdate
      ? incoming.installationId
      : sameToken
        ? base.installationId
        : undefined,
    pairingDeviceToken: incoming.hasToken
      ? incoming.pairingDeviceToken
      : carryForward
        ? base.pairingDeviceToken
        : undefined
  }
}

function isSnapshotCovering(snapshot: ThrottleSnapshot | null, incoming: NormalizedArgs): boolean {
  if (
    snapshot === null ||
    (!incoming.clearOnly &&
      (incoming.now < snapshot.lastMarkedAt ||
        incoming.now - snapshot.lastMarkedAt >= LAST_USED_PERSIST_INTERVAL_MS))
  ) {
    return false
  }
  const sameToken = incoming.pairingDeviceToken === snapshot.pairingDeviceToken
  const runtimeIdCovered =
    incoming.runtimeId === null ||
    incoming.runtimeId === snapshot.runtimeId ||
    (incoming.hasToken && sameToken && incoming.runtimeId === snapshot.tokenizedRuntimeId)
  if (!incoming.hasToken) {
    return runtimeIdCovered
  }
  return (
    runtimeIdCovered &&
    (incoming.hostPlatform === undefined ||
      (sameToken && incoming.hostPlatform === snapshot.hostPlatform)) &&
    (incoming.pairedDeviceId == null ||
      (sameToken && incoming.pairedDeviceId === snapshot.pairedDeviceId)) &&
    (incoming.installationId === undefined ||
      (sameToken && incoming.installationId === snapshot.installationId))
  )
}

function staysCoveredAcrossPending(
  base: ThrottleSnapshot | null,
  dispatches: readonly PendingDispatch[],
  incoming: NormalizedArgs
): boolean {
  let current = base
  if (!isSnapshotCovering(current, incoming)) {
    return false
  }
  for (const dispatch of dispatches) {
    current = applyUpdate(current, dispatch.args)
    if (!isSnapshotCovering(current, incoming)) {
      return false
    }
  }
  return true
}

function intersectSnapshots(
  a: ThrottleSnapshot | null,
  b: ThrottleSnapshot | null
): ThrottleSnapshot | null {
  if (a === null || b === null) {
    return null
  }
  const sameToken = a.pairingDeviceToken === b.pairingDeviceToken
  return {
    lastMarkedAt: Math.min(a.lastMarkedAt, b.lastMarkedAt),
    runtimeId: a.runtimeId === b.runtimeId ? a.runtimeId : null,
    tokenizedRuntimeId:
      sameToken && a.tokenizedRuntimeId === b.tokenizedRuntimeId ? a.tokenizedRuntimeId : null,
    hostPlatform: sameToken && a.hostPlatform === b.hostPlatform ? a.hostPlatform : undefined,
    pairedDeviceId:
      sameToken && a.pairedDeviceId === b.pairedDeviceId ? a.pairedDeviceId : undefined,
    installationId:
      sameToken && a.installationId === b.installationId ? a.installationId : undefined,
    pairingDeviceToken: sameToken ? a.pairingDeviceToken : undefined
  }
}

function findCoalescedResult(
  entry: ThrottleEntry,
  incoming: NormalizedArgs
): Promise<EnvironmentStoreSuccess> | null {
  if (staysCoveredAcrossPending(entry.confirmed, entry.pending, incoming)) {
    return Promise.resolve(MARK_USED_SUCCESS)
  }
  // Only a single in-flight command (plus confirmed fields untouched by earlier pending ones)
  // may cover an overlapping call; never merge unconfirmed fields across pending commands.
  let safeBase = entry.confirmed
  for (let i = 0; i < entry.pending.length; i += 1) {
    const candidate = entry.pending[i]!
    const withCandidate = applyUpdate(safeBase, candidate.args)
    if (staysCoveredAcrossPending(withCandidate, entry.pending.slice(i + 1), incoming)) {
      return candidate.promise.then(() => MARK_USED_SUCCESS)
    }
    safeBase = intersectSnapshots(safeBase, withCandidate)
  }
  return null
}

function ensureThrottleEntry(key: string): ThrottleEntry {
  const existing = throttleEntries.get(key)
  if (existing) {
    return existing
  }
  if (throttleEntries.size >= MAX_THROTTLE_ENTRIES) {
    let evictKey: string | undefined
    for (const [candidateKey, candidateEntry] of throttleEntries) {
      if (candidateEntry.pending.length === 0) {
        evictKey = candidateKey
        break
      }
      evictKey ??= candidateKey
    }
    if (evictKey !== undefined) {
      throttleEntries.delete(evictKey)
    }
  }
  const created: ThrottleEntry = { confirmed: null, pending: [] }
  throttleEntries.set(key, created)
  return created
}

export function clearMarkEnvironmentUsedThrottle(): void {
  throttleGeneration += 1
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
  const [userDataPath, selector, rawArgs] = command.args
  const incoming = normalizeArgs(rawArgs)
  if (!incoming) {
    return enqueue()
  }
  const key = `${userDataPath}\0${selector}`
  const existing = throttleEntries.get(key)
  if (existing) {
    const coalesced = findCoalescedResult(existing, incoming)
    if (coalesced) {
      return coalesced
    }
  }

  const generation = throttleGeneration
  const entry = ensureThrottleEntry(key)
  const dispatched = enqueue()
  const pending: PendingDispatch = { args: incoming, promise: dispatched }
  entry.pending.push(pending)

  return dispatched.then(
    (result) => {
      if (generation !== throttleGeneration) {
        return result
      }
      const index = entry.pending.indexOf(pending)
      if (index !== -1) {
        entry.pending.splice(index, 1)
      }
      entry.confirmed = applyUpdate(entry.confirmed, incoming)
      return result
    },
    (error: unknown) => {
      if (generation === throttleGeneration) {
        const index = entry.pending.indexOf(pending)
        if (index !== -1) {
          entry.pending.splice(index, 1)
        }
        if (entry.confirmed === null && entry.pending.length === 0) {
          throttleEntries.delete(key)
        }
      }
      throw error
    }
  )
}

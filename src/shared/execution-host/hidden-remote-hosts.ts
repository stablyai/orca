import {
  canonicalExecutionHostId,
  isOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from './execution-host'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from './managed-orcad-execution-host'

/** Remote hosts hidden by the user on this client: absent everywhere except Settings. */
export type HiddenRemoteHostSettings = {
  hiddenExecutionHostIds?: ExecutionHostId[]
}

const EMPTY_HIDDEN_HOST_ID_SET: ReadonlySet<ExecutionHostId> = new Set()

/** Validated, canonical remote host IDs. Rejects `local`, owned plumbing SSH targets, and unparsable IDs. */
export function normalizeHiddenExecutionHostIds(value: unknown): ExecutionHostId[] {
  if (!Array.isArray(value)) {
    return []
  }
  const normalized: ExecutionHostId[] = []
  const seen = new Set<ExecutionHostId>()
  for (const raw of value) {
    if (typeof raw !== 'string') {
      continue
    }
    const parsed = parseRoutableExecutionHostId(raw)
    if (!parsed || parsed.kind === 'local') {
      continue
    }
    if (parsed.kind === 'ssh' && isOwnedSshTargetId(parsed.targetId)) {
      continue
    }
    const canonical = canonicalExecutionHostId(parsed.id)
    if (!canonical || canonical === LOCAL_EXECUTION_HOST_ID || seen.has(canonical)) {
      continue
    }
    seen.add(canonical)
    normalized.push(canonical)
  }
  return normalized
}

export function sameHiddenExecutionHostIds(
  a: readonly ExecutionHostId[] | null | undefined,
  b: readonly ExecutionHostId[] | null | undefined
): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function expandManagedHostPairs(
  ids: Set<ExecutionHostId>,
  runtimeEnvironments: readonly ManagedOrcadEnvironmentSummary[] | undefined
): void {
  if (!runtimeEnvironments || runtimeEnvironments.length === 0) {
    return
  }
  let changed = true
  while (changed) {
    changed = false
    for (const environment of runtimeEnvironments) {
      const sshTargetId = getManagedOrcadSshTargetId(environment)
      if (!sshTargetId) {
        continue
      }
      const runtimeHostId = toRuntimeExecutionHostId(environment.id.trim())
      const sshHostId = toSshExecutionHostId(sshTargetId)
      if (ids.has(runtimeHostId) || ids.has(sshHostId)) {
        if (!ids.has(runtimeHostId)) {
          ids.add(runtimeHostId)
          changed = true
        }
        if (!ids.has(sshHostId)) {
          ids.add(sshHostId)
          changed = true
        }
      }
    }
  }
}

/** Expand saved hidden IDs across managed SSH ↔ Orca server pairs and relayed WSL children. */
export function getHiddenExecutionHostIdSet(
  settings: Pick<HiddenRemoteHostSettings, 'hiddenExecutionHostIds'> | null | undefined,
  options?: {
    runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
    relayedWslHosts?: readonly { environmentId: string; pairedEnvironmentId: string }[]
  }
): ReadonlySet<ExecutionHostId> {
  const raw = settings?.hiddenExecutionHostIds
  if (!raw || raw.length === 0) {
    return EMPTY_HIDDEN_HOST_ID_SET
  }
  const hidden = new Set<ExecutionHostId>()
  for (const entry of raw) {
    const canonical = canonicalExecutionHostId(entry)
    if (canonical && canonical !== LOCAL_EXECUTION_HOST_ID) {
      hidden.add(canonical)
    }
  }
  if (hidden.size === 0) {
    return EMPTY_HIDDEN_HOST_ID_SET
  }
  expandManagedHostPairs(hidden, options?.runtimeEnvironments)
  for (const relayed of options?.relayedWslHosts ?? []) {
    const parentHostId = toRuntimeExecutionHostId(relayed.pairedEnvironmentId)
    if (hidden.has(parentHostId)) {
      hidden.add(toRuntimeExecutionHostId(relayed.environmentId))
    }
  }
  return hidden
}

export function isExecutionHostHidden(
  hostId: string | null | undefined,
  hiddenHostIds: ReadonlySet<ExecutionHostId> | undefined
): boolean {
  if (!hiddenHostIds || hiddenHostIds.size === 0 || !hostId) {
    return false
  }
  const canonical = canonicalExecutionHostId(hostId)
  return canonical !== null && canonical !== LOCAL_EXECUTION_HOST_ID && hiddenHostIds.has(canonical)
}

/** True when a notification request originates from a remote host hidden in `settings`. */
export function isNotificationRequestOnHiddenHost(
  settings: Pick<HiddenRemoteHostSettings, 'hiddenExecutionHostIds'> | null | undefined,
  request: {
    executionHost?: string | null
    workspaceExecutionHostId?: string | null
    notificationSourceId?: string | null
  }
): boolean {
  const hiddenHostIds = getHiddenExecutionHostIdSet(settings)
  return (
    hiddenHostIds.size > 0 &&
    (isExecutionHostHidden(request.executionHost, hiddenHostIds) ||
      isExecutionHostHidden(request.workspaceExecutionHostId, hiddenHostIds) ||
      isExecutionHostHidden(request.notificationSourceId, hiddenHostIds))
  )
}

/** Collect all IDs representing a host (including its paired managed SSH/runtime counterpart) for atomic hide/unhide. */
export function expandHiddenToggleHostIds(
  hostId: ExecutionHostId,
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
): ExecutionHostId[] {
  const canonical = canonicalExecutionHostId(hostId)
  if (!canonical || canonical === LOCAL_EXECUTION_HOST_ID) {
    return []
  }
  const parsed = parseExecutionHostId(canonical)
  if (!parsed || parsed.kind === 'local') {
    return []
  }
  const ids = new Set<ExecutionHostId>([canonical])
  expandManagedHostPairs(ids, runtimeEnvironments)
  return [...ids]
}

/** Compute the next persisted `hiddenExecutionHostIds` list after hiding or re-enabling a host. */
export function toggleHiddenExecutionHostIds(
  current: readonly ExecutionHostId[] | null | undefined,
  hostId: ExecutionHostId,
  hidden: boolean,
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
): ExecutionHostId[] {
  const existing = normalizeHiddenExecutionHostIds(current)
  const targetIds = expandHiddenToggleHostIds(hostId, runtimeEnvironments)
  if (targetIds.length === 0) {
    return existing
  }
  const targetSet = new Set(targetIds)
  if (hidden) {
    const next = [...existing]
    for (const id of targetIds) {
      if (!next.includes(id)) {
        next.push(id)
      }
    }
    return next
  }
  return existing.filter((id) => !targetSet.has(id))
}

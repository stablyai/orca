import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  claimItemIdentity,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WindowOwnershipView
} from './window-claim-types'

/** Build a local old->new workspace key lookup, ignoring empty or no-op entries. */
export function buildLocalWorkspaceIdMigrationMap(
  pairs: readonly (readonly [string, string])[] | undefined
): Map<string, string> {
  const oldToNew = new Map<string, string>()
  if (!pairs) {
    return oldToNew
  }
  for (const [oldKey, newKey] of pairs) {
    if (oldKey && newKey && oldKey !== newKey && !oldToNew.has(oldKey)) {
      oldToNew.set(oldKey, newKey)
    }
  }
  return oldToNew
}

/** Remap a local workspace or group claim to its migrated workspace key, preserving group and non-local identities. */
export function remapLocalWorkspaceClaim(
  claim: WindowClaim,
  oldToNew: ReadonlyMap<string, string>
): WindowClaim {
  if (claim.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return claim
  }
  if (claim.kind === 'workspace' || claim.kind === 'group') {
    const nextKey = oldToNew.get(claim.workspaceKey)
    if (nextKey !== undefined && nextKey !== claim.workspaceKey) {
      return { ...claim, workspaceKey: nextKey }
    }
  }
  return claim
}

/** Remap local workspace and group claims in one window, deduplicating by claim identity. */
export function remapLocalWorkspaceClaims(
  claims: readonly WindowClaim[],
  oldToNew: ReadonlyMap<string, string>
): { readonly claims: readonly WindowClaim[]; readonly changed: boolean } {
  if (oldToNew.size === 0 || claims.length === 0) {
    return { claims, changed: false }
  }
  let changed = false
  const next: WindowClaim[] = []
  const seen = new Set<ClaimItemIdentity>()
  for (const claim of claims) {
    const remapped = remapLocalWorkspaceClaim(claim, oldToNew)
    if (remapped !== claim) {
      changed = true
    }
    const id = claimItemIdentity(remapped)
    if (seen.has(id)) {
      changed = true
      continue
    }
    seen.add(id)
    next.push(remapped)
  }
  return changed ? { claims: next, changed: true } : { claims, changed: false }
}

/** Remap a per-window activeWorkspace pointer when it names a migrated local workspace. */
export function remapLocalWorkspaceView(
  view: WindowOwnershipView,
  oldToNew: ReadonlyMap<string, string>
): WindowOwnershipView {
  const active = view.activeWorkspace
  if (!active || active.hostId !== LOCAL_EXECUTION_HOST_ID || oldToNew.size === 0) {
    return view
  }
  const nextKey = oldToNew.get(active.workspaceKey)
  if (nextKey === undefined || nextKey === active.workspaceKey) {
    return view
  }
  return {
    ...view,
    activeWorkspace: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: nextKey
    }
  }
}

/** Remap local workspace/group claims and active view inside a persisted ownership payload. */
export function remapLocalWorkspacePayload(
  payload: WindowOwnershipPayload,
  oldToNew: ReadonlyMap<string, string>
): { readonly payload: WindowOwnershipPayload; readonly changed: boolean } {
  if (oldToNew.size === 0) {
    return { payload, changed: false }
  }
  const claims = remapLocalWorkspaceClaims(payload.claims, oldToNew)
  const view = remapLocalWorkspaceView(payload.view, oldToNew)
  if (!claims.changed && view === payload.view) {
    return { payload, changed: false }
  }
  return {
    payload: {
      v: payload.v,
      claims: claims.claims,
      view
    },
    changed: true
  }
}

import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import {
  claimItemIdentity,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WindowOwnershipView,
  type WindowWorkspaceRef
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

/** Where a window's items went; each answers its input unchanged for an item that stayed. */
export type WindowItemRemap = {
  readonly workspace: (ref: WindowWorkspaceRef) => WindowWorkspaceRef
  readonly projectHost?: (hostId: ExecutionHostId, repoId: string) => ExecutionHostId
}

export function localWorkspaceIdRemap(oldToNew: ReadonlyMap<string, string>): WindowItemRemap {
  return {
    workspace: (ref) => {
      const nextKey =
        ref.hostId === LOCAL_EXECUTION_HOST_ID ? oldToNew.get(ref.workspaceKey) : undefined
      return nextKey === undefined || nextKey === ref.workspaceKey
        ? ref
        : { hostId: ref.hostId, workspaceKey: nextKey }
    }
  }
}

function remapWindowClaim(claim: WindowClaim, remap: WindowItemRemap): WindowClaim {
  if (claim.kind === 'project') {
    const hostId = remap.projectHost?.(claim.hostId, claim.repoId) ?? claim.hostId
    return hostId === claim.hostId ? claim : { ...claim, hostId }
  }
  if (claim.kind === 'bot') {
    return claim
  }
  const ref = { hostId: claim.hostId, workspaceKey: claim.workspaceKey }
  const next = remap.workspace(ref)
  return next === ref ? claim : { ...claim, hostId: next.hostId, workspaceKey: next.workspaceKey }
}

/** Remap the claims of one window, deduplicating by claim identity. */
export function remapWindowClaims(
  claims: readonly WindowClaim[],
  remap: WindowItemRemap
): { readonly claims: readonly WindowClaim[]; readonly changed: boolean } {
  let changed = false
  const next: WindowClaim[] = []
  const seen = new Set<ClaimItemIdentity>()
  for (const claim of claims) {
    const remapped = remapWindowClaim(claim, remap)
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

/** Remap a per-window activeWorkspace pointer when it names a workspace that went elsewhere. */
export function remapWindowView(
  view: WindowOwnershipView,
  remap: WindowItemRemap
): WindowOwnershipView {
  const active = view.activeWorkspace
  const next = active && remap.workspace(active)
  return next === active ? view : { ...view, activeWorkspace: next }
}

/** Remap the claims and active view inside a persisted ownership payload. */
export function remapWindowPayload(
  payload: WindowOwnershipPayload,
  remap: WindowItemRemap
): { readonly payload: WindowOwnershipPayload; readonly changed: boolean } {
  const claims = remapWindowClaims(payload.claims, remap)
  const view = remapWindowView(payload.view, remap)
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

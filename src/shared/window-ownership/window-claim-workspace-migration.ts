import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { splitWorktreeId } from '../worktree/id'
import {
  claimItemIdentity,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims,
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

/** Which window gets each item: one that names it or its project there already goes before one whose claim would move there. */
export function remappedItemHolders(
  windows: readonly WindowClaims[],
  remap: WindowItemRemap
): ReadonlyMap<ClaimItemIdentity, string> {
  const holders = new Map<ClaimItemIdentity, string>()
  const arriving: [WindowClaim, string][] = []
  for (const { windowKey, claims } of windows) {
    for (const claim of claims) {
      const remapped = remapWindowClaim(claim, remap)
      const item: WindowClaim =
        remapped.kind === 'bot'
          ? { kind: 'workspace', hostId: remapped.hostId, workspaceKey: remapped.homeWorkspaceKey }
          : remapped
      if (remapped !== claim) {
        arriving.push([item, windowKey])
      } else if (!holders.has(claimItemIdentity(item))) {
        holders.set(claimItemIdentity(item), windowKey)
      }
    }
  }
  const settled = new Map(holders)
  for (const [item, windowKey] of arriving) {
    const id = claimItemIdentity(item)
    if (!holders.has(id)) {
      holders.set(id, settledProjectHolder(settled, item) ?? windowKey)
    }
  }
  return holders
}

function settledProjectHolder(
  settled: ReadonlyMap<ClaimItemIdentity, string>,
  item: WindowClaim
): string | undefined {
  if (item.kind !== 'workspace' && item.kind !== 'group') {
    return undefined
  }
  const repoId = splitWorktreeId(item.workspaceKey)?.repoId
  return repoId === undefined
    ? undefined
    : settled.get(claimItemIdentity({ kind: 'project', hostId: item.hostId, repoId }))
}

type RemappedWindowClaims = {
  readonly claims: readonly WindowClaim[]
  readonly changed: boolean
  /** Claims left as they were, because another window has the item they would move to. */
  readonly stale: readonly WindowClaim[]
}

/** Remap the claims of one window, deduplicating by claim identity. */
function remapWindowClaims(
  claims: readonly WindowClaim[],
  remap: WindowItemRemap,
  isMine: (item: ClaimItemIdentity) => boolean
): RemappedWindowClaims {
  let changed = false
  const next: WindowClaim[] = []
  const stale: WindowClaim[] = []
  const seen = new Set<ClaimItemIdentity>()
  for (const claim of claims) {
    let remapped = remapWindowClaim(claim, remap)
    if (remapped !== claim && !isMine(claimItemIdentity(remapped))) {
      stale.push(claim)
      remapped = claim
    }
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
  return changed ? { claims: next, changed, stale } : { claims, changed, stale }
}

/** Remap a per-window activeWorkspace pointer when it names a workspace that went elsewhere. */
function remapWindowView(view: WindowOwnershipView, remap: WindowItemRemap): WindowOwnershipView {
  const active = view.activeWorkspace
  const next = active && remap.workspace(active)
  return next === active ? view : { ...view, activeWorkspace: next }
}

/** Remap the claims and active view of one window's payload. */
export function remapWindowPayload(
  payload: WindowOwnershipPayload,
  remap: WindowItemRemap,
  isMine: (item: ClaimItemIdentity) => boolean = () => true
): RemappedWindowClaims & { readonly payload: WindowOwnershipPayload } {
  const claims = remapWindowClaims(payload.claims, remap, isMine)
  const moved = remapWindowView(payload.view, remap)
  // A window that keeps a stale claim shows only what it holds.
  const view =
    claims.stale.length === 0 || holdsActiveWorkspace(claims.claims, moved) ? moved : payload.view
  const changed = claims.changed || view !== payload.view
  return {
    ...claims,
    changed,
    payload: changed ? { v: payload.v, claims: claims.claims, view } : payload
  }
}

function holdsActiveWorkspace(
  claims: readonly WindowClaim[],
  { activeWorkspace: active }: WindowOwnershipView
): boolean {
  return claims.some(
    (claim) =>
      (claim.kind === 'workspace' || claim.kind === 'group') &&
      claim.hostId === active?.hostId &&
      claim.workspaceKey === active.workspaceKey
  )
}

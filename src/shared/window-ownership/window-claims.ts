import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../folder-workspaces/folder-workspace-worktree'
import {
  cloneSplitSelection,
  parseSplitSelection,
  type WindowSplitSelection
} from './window-split-selection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../worktree/host-qualified-identity'

export const MAIN_WINDOW_KEY = 'main'
export const WINDOW_OWNERSHIP_PAYLOAD_VERSION = 1 as const

export type ClaimKind = 'project' | 'workspace' | 'group'

export type ProjectWindowClaim = {
  readonly kind: 'project'
  readonly hostId: ExecutionHostId
  readonly repoId: string
}

export type WorkspaceWindowClaim = {
  readonly kind: 'workspace'
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly instanceId?: string
}

/** Where a tab popped out of a strip goes back to: its old group, before the tab that followed it. */
export type GroupClaimReturnTo = {
  readonly groupId: string
  readonly beforeTabId: string | null
}

/** A tab window's claim on one group of a workspace's shared layout; the group stays in that layout. */
export type GroupWindowClaim = {
  readonly kind: 'group'
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly groupId: string
  /** Set when the group was made by popping a tab out of a strip. */
  readonly returnTo?: GroupClaimReturnTo
}

export type WindowClaim = ProjectWindowClaim | WorkspaceWindowClaim | GroupWindowClaim
export type Stage1WindowClaim = ProjectWindowClaim | WorkspaceWindowClaim

export type WindowClaims = {
  readonly windowKey: string
  /** claims[0] is the primary claim; dropping it closes the window. A tab window holds only group claims
   * of one workspace and closes when none is left. */
  readonly claims: readonly WindowClaim[]
  /** Stable monotonic display number assigned once on open (Main = 1, secondary >= 2). */
  readonly windowNumber?: number
  /** Project window owning this nested workspace window according to O1, if any. */
  readonly parentWindowKey?: string
}

/** True for the app-wide floating terminal workspace claim (W11: ephemeral secondary claim only). */
export function isFloatingTerminalWindowClaim(claim: WindowClaim): boolean {
  return (
    claim.kind === 'workspace' &&
    claim.hostId === LOCAL_EXECUTION_HOST_ID &&
    claim.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID
  )
}

export type WindowWorkspaceRef = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
}

export type WindowOwnershipView = {
  readonly activeWorkspace: WindowWorkspaceRef | null
  readonly activeRepoId: string | null
  readonly split?: WindowSplitSelection
}

export type WindowOwnershipPayload = {
  readonly v: typeof WINDOW_OWNERSHIP_PAYLOAD_VERSION
  readonly claims: readonly WindowClaim[]
  readonly view: WindowOwnershipView
}

export type WindowOwnershipSnapshot = {
  readonly claims: readonly WindowClaims[]
  /** Sparse map of non-main workspace owners; absent means main. */
  readonly ownerByWorkspace: Readonly<Record<string, string>>
  /** Sparse: workspaces with groups held by tab windows, and the tabs each such window shows. */
  readonly splitByWorkspace?: Readonly<Record<string, readonly WorkspaceSplitWindow[]>>
}

export type WorkspaceSplitWindow = {
  readonly windowKey: string
  readonly tabIds: readonly string[]
}

export type WorkspaceIdentity = HostScopedWorktreeKey

declare const projectIdentityBrand: unique symbol
export type ProjectIdentity = `${ExecutionHostId}|${string}` & {
  readonly [projectIdentityBrand]: true
}

declare const claimItemIdentityBrand: unique symbol
export type ClaimItemIdentity = string & { readonly [claimItemIdentityBrand]: true }

export function workspaceIdentityOf(
  hostId: ExecutionHostId,
  workspaceKey: string
): WorkspaceIdentity {
  return composeWorktreeHostIdentity(hostId, workspaceKey)
}

export function projectIdentityOf(hostId: ExecutionHostId, repoId: string): ProjectIdentity {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: composeWorktreeHostIdentity encodes `${hostId}|${repoId}` with the canonical host delimiter.
  return composeWorktreeHostIdentity(hostId, repoId) as unknown as ProjectIdentity
}

export function claimItemIdentity(claim: WindowClaim): ClaimItemIdentity {
  let raw: string
  switch (claim.kind) {
    case 'project':
      raw = `project:${projectIdentityOf(claim.hostId, claim.repoId)}`
      break
    case 'workspace':
      raw = `workspace:${workspaceIdentityOf(claim.hostId, claim.workspaceKey)}`
      break
    case 'group':
      raw = `group:${encodeURIComponent(claim.hostId)}|${encodeURIComponent(claim.workspaceKey)}|${encodeURIComponent(claim.groupId)}`
      break
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sole constructor of ClaimItemIdentity; each kind has a distinct prefix.
  return raw as ClaimItemIdentity
}

export function isStage1WindowClaim(claim: WindowClaim): claim is Stage1WindowClaim {
  return claim.kind === 'project' || claim.kind === 'workspace'
}

export function hasProjectClaim(windows: readonly WindowClaims[]): boolean {
  for (const entry of windows) {
    for (const claim of entry.claims) {
      if (claim.kind === 'project') {
        return true
      }
    }
  }
  return false
}

export function cloneWindowClaim(claim: WindowClaim): WindowClaim {
  switch (claim.kind) {
    case 'project':
      return { kind: 'project', hostId: claim.hostId, repoId: claim.repoId }
    case 'workspace':
      return claim.instanceId !== undefined
        ? {
            kind: 'workspace',
            hostId: claim.hostId,
            workspaceKey: claim.workspaceKey,
            instanceId: claim.instanceId
          }
        : { kind: 'workspace', hostId: claim.hostId, workspaceKey: claim.workspaceKey }
    case 'group':
      return {
        kind: 'group',
        hostId: claim.hostId,
        workspaceKey: claim.workspaceKey,
        groupId: claim.groupId,
        ...(claim.returnTo
          ? {
              returnTo: { groupId: claim.returnTo.groupId, beforeTabId: claim.returnTo.beforeTabId }
            }
          : {})
      }
  }
}

/** True for a tab window's claims: group claims only, all of one workspace (S3). */
export function isTabWindowClaims(claims: readonly WindowClaim[]): boolean {
  const first = claims[0]
  if (first?.kind !== 'group') {
    return false
  }
  return claims.every(
    (claim) =>
      claim.kind === 'group' &&
      claim.hostId === first.hostId &&
      claim.workspaceKey === first.workspaceKey
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseExactHostId(value: unknown): ExecutionHostId | null {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseRoutableExecutionHostId(value)
  return parsed && parsed.id === value ? parsed.id : null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Parse one persisted claim strictly, including the reserved `group` kind. */
export function parseWindowClaim(raw: unknown): WindowClaim | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (!hostId) {
    return null
  }
  if (raw.kind === 'project') {
    if (!isNonEmptyString(raw.repoId) || projectGroupIdFromRepoId(raw.repoId) !== null) {
      return null
    }
    return { kind: 'project', hostId, repoId: raw.repoId }
  }
  if (raw.kind === 'workspace') {
    if (!isNonEmptyString(raw.workspaceKey)) {
      return null
    }
    if (raw.instanceId !== undefined && !isNonEmptyString(raw.instanceId)) {
      return null
    }
    return raw.instanceId !== undefined
      ? { kind: 'workspace', hostId, workspaceKey: raw.workspaceKey, instanceId: raw.instanceId }
      : { kind: 'workspace', hostId, workspaceKey: raw.workspaceKey }
  }
  if (raw.kind === 'group') {
    if (!isNonEmptyString(raw.workspaceKey) || !isNonEmptyString(raw.groupId)) {
      return null
    }
    const claim = {
      kind: 'group',
      hostId,
      workspaceKey: raw.workspaceKey,
      groupId: raw.groupId
    } as const
    if (raw.returnTo === undefined) {
      return claim
    }
    const returnTo = parseReturnTo(raw.returnTo)
    return returnTo ? { ...claim, returnTo } : null
  }
  return null
}

function parseReturnTo(raw: unknown): GroupClaimReturnTo | null {
  if (
    !isPlainObject(raw) ||
    !isNonEmptyString(raw.groupId) ||
    (raw.beforeTabId !== null && !isNonEmptyString(raw.beforeTabId))
  ) {
    return null
  }
  return { groupId: raw.groupId, beforeTabId: raw.beforeTabId }
}

function parseWindowOwnershipView(raw: unknown): WindowOwnershipView | null {
  if (!isPlainObject(raw)) {
    return null
  }
  let activeWorkspace: WindowWorkspaceRef | null
  if (raw.activeWorkspace === null) {
    activeWorkspace = null
  } else if (isPlainObject(raw.activeWorkspace)) {
    const hostId = parseExactHostId(raw.activeWorkspace.hostId)
    if (!hostId || !isNonEmptyString(raw.activeWorkspace.workspaceKey)) {
      return null
    }
    activeWorkspace = { hostId, workspaceKey: raw.activeWorkspace.workspaceKey }
  } else {
    return null
  }
  if (raw.activeRepoId !== null && !isNonEmptyString(raw.activeRepoId)) {
    return null
  }
  if (raw.split === undefined) {
    return { activeWorkspace, activeRepoId: raw.activeRepoId }
  }
  const split = parseSplitSelection(raw.split)
  return split ? { activeWorkspace, activeRepoId: raw.activeRepoId, split } : null
}

export function encodeWindowOwnershipPayload(
  payload: WindowOwnershipPayload
): WindowOwnershipPayload {
  return {
    v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
    claims: payload.claims.map(cloneWindowClaim),
    view: {
      activeWorkspace: payload.view.activeWorkspace
        ? {
            hostId: payload.view.activeWorkspace.hostId,
            workspaceKey: payload.view.activeWorkspace.workspaceKey
          }
        : null,
      activeRepoId: payload.view.activeRepoId,
      ...(payload.view.split ? { split: cloneSplitSelection(payload.view.split) } : {})
    }
  }
}

/** Strict decoder: unknown version, malformed claim, empty claims, duplicate items, or group claims mixed
 * with other kinds or spanning workspaces return null. */
export function decodeWindowOwnershipPayload(raw: unknown): WindowOwnershipPayload | null {
  if (!isPlainObject(raw) || raw.v !== WINDOW_OWNERSHIP_PAYLOAD_VERSION) {
    return null
  }
  if (!Array.isArray(raw.claims) || raw.claims.length === 0) {
    return null
  }
  const view = parseWindowOwnershipView(raw.view)
  if (!view) {
    return null
  }
  const claims: WindowClaim[] = []
  const seenItems = new Set<ClaimItemIdentity>()
  for (const rawClaim of raw.claims) {
    const parsed = parseWindowClaim(rawClaim)
    if (!parsed) {
      return null
    }
    const itemId = claimItemIdentity(parsed)
    if (seenItems.has(itemId)) {
      return null
    }
    seenItems.add(itemId)
    claims.push(parsed)
  }
  if (claims.some((claim) => claim.kind === 'group') && !isTabWindowClaims(claims)) {
    return null
  }
  return { v: WINDOW_OWNERSHIP_PAYLOAD_VERSION, claims, view }
}

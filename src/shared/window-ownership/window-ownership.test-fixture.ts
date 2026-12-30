import { expect } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { folderWorkspaceRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  isNonProjectWorkspaceRow,
  type WorkspaceMembershipRoots
} from './project-membership-roots'
import type { PersistedOwnershipWindowRecord } from './window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  projectIdentityOf,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from './window-claims'
import { diffWorkspaceOwners, ownerOf, resolveWorkspaceOwners } from './window-owner-resolution'

export const EMPTY_VIEW = { activeWorkspace: null, activeRepoId: null } as const
export const EMPTY_ROOTS = EMPTY_WORKSPACE_MEMBERSHIP_ROOTS

export const wsId = (key: string, hostId: ExecutionHostId = 'local'): WorkspaceIdentity =>
  workspaceIdentityOf(hostId, key)

/** Owners by window key, as the lifecycle resolves them. */
export const desiredOwners = (
  claims: readonly WindowClaims[],
  workspaces: Parameters<typeof resolveWorkspaceOwners>[1],
  roots: WorkspaceMembershipRoots
): Map<WorkspaceIdentity, string> => resolveWorkspaceOwners(claims, workspaces, roots, (key) => key)

export function wt(
  id: string,
  repoId: string,
  opts: {
    hostId?: ExecutionHostId
    instanceId?: string
    isArchived?: boolean
    runtimeOwnerEnvironmentId?: string
  } = {}
): Worktree {
  return {
    id,
    repoId,
    hostId: opts.hostId ?? LOCAL_EXECUTION_HOST_ID,
    ...(opts.instanceId !== undefined ? { instanceId: opts.instanceId } : {}),
    ...(opts.runtimeOwnerEnvironmentId !== undefined
      ? { runtimeOwnerEnvironmentId: opts.runtimeOwnerEnvironmentId }
      : {}),
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: opts.isArchived ?? false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path: id,
    head: 'abc',
    branch: 'main',
    isBare: false,
    isMainWorktree: false
  }
}

export const folderRow = (
  id: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Worktree => wt(folderWorkspaceKey(id), folderWorkspaceRepoId('group-1'), { hostId })

export const projClaim = (
  repoId: string,
  hostId: ExecutionHostId = 'local'
): ProjectWindowClaim => ({
  kind: 'project',
  hostId,
  repoId
})

export const wsClaim = (
  workspaceKey: string,
  instanceId?: string,
  hostId: ExecutionHostId = 'local'
): WorkspaceWindowClaim =>
  instanceId !== undefined
    ? { kind: 'workspace', hostId, workspaceKey, instanceId }
    : { kind: 'workspace', hostId, workspaceKey }

export const lineageEdge = (child: Worktree, parent: Worktree): WorktreeLineage => ({
  worktreeId: child.id,
  worktreeInstanceId: child.instanceId ?? `${child.id}-inst`,
  parentWorktreeId: parent.id,
  parentWorktreeInstanceId: parent.instanceId ?? `${parent.id}-inst`,
  origin: 'orchestration',
  capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
  createdAt: 1
})

export const persisted = (
  windowKey: string,
  kind: PersistedOwnershipWindowRecord['kind'],
  claims: readonly WindowClaim[],
  extra: { parentWindowKey?: string; v?: number } = {}
): PersistedOwnershipWindowRecord => ({
  windowKey,
  kind,
  ...(extra.parentWindowKey ? { parentWindowKey: extra.parentWindowKey } : {}),
  payload: { v: extra.v ?? 1, claims, view: EMPTY_VIEW }
})

export function expectOwners(
  desired: ReadonlyMap<WorkspaceIdentity, string>,
  expected: Readonly<Record<string, string>>
): void {
  const actual: Record<string, string> = {}
  for (const key of Object.keys(expected)) {
    actual[key] = MAIN_WINDOW_KEY
  }
  for (const [ws, owner] of desired) {
    if (Object.hasOwn(expected, ws)) {
      actual[ws] = owner
    }
  }
  expect(actual).toEqual(expected)
}

export function applyDiff(
  applied: ReadonlyMap<WorkspaceIdentity, string>,
  desired: ReadonlyMap<WorkspaceIdentity, string>
): Map<WorkspaceIdentity, string> {
  const next = new Map(applied)
  for (const change of diffWorkspaceOwners(applied, desired).changes) {
    if (change.toWindowKey === MAIN_WINDOW_KEY) {
      next.delete(change.workspace)
    } else {
      next.set(change.workspace, change.toWindowKey)
    }
  }
  return next
}

/** Assert invariants I1 (total single owner backed by a covering claim) and I2 (exclusive claims, primary claim, no main claims). */
export function assertOwnershipInvariants(
  windowClaims: readonly WindowClaims[],
  workspaces: readonly Worktree[],
  desired: ReadonlyMap<WorkspaceIdentity, string>,
  roots: WorkspaceMembershipRoots
): void {
  const windowKeys = new Set<string>()
  const claimedItems = new Set<ClaimItemIdentity>()
  const claimsByWindow = new Map<string, WindowClaims>()

  for (const entry of windowClaims) {
    expect(entry.windowKey).not.toBe('')
    expect(entry.windowKey).not.toBe(MAIN_WINDOW_KEY)
    expect(windowKeys.has(entry.windowKey)).toBe(false)
    windowKeys.add(entry.windowKey)
    expect(entry.claims.length).toBeGreaterThanOrEqual(1)
    claimsByWindow.set(entry.windowKey, entry)
    for (const claim of entry.claims) {
      expect(claim.kind).not.toBe('group')
      const itemId = claimItemIdentity(claim)
      expect(claimedItems.has(itemId)).toBe(false)
      claimedItems.add(itemId)
    }
  }

  for (const [ws, owner] of desired) {
    expect(owner).not.toBe(MAIN_WINDOW_KEY)
    expect(claimsByWindow.has(owner)).toBe(true)
    expect(ownerOf(desired, ws)).toBe(owner)
  }

  for (const row of workspaces) {
    const identity = wsId(row.id, row.hostId ?? LOCAL_EXECUTION_HOST_ID)
    const owner = ownerOf(desired, identity)
    expect(owner.length).toBeGreaterThan(0)
    const rootProject = roots.projectByIdentity.get(identity) ?? null
    const enclosingAnchor = roots.enclosingClaimAnchorByIdentity?.get(identity) ?? null
    const claimCovers = (claim: WindowClaim): boolean => {
      if (claim.kind === 'workspace') {
        const claimIdentity = wsId(claim.workspaceKey, claim.hostId)
        if (claimIdentity === identity) {
          return (
            claim.instanceId === undefined ||
            row.instanceId === undefined ||
            claim.instanceId === row.instanceId
          )
        }
        return enclosingAnchor !== null && enclosingAnchor === claimIdentity
      }
      return (
        claim.kind === 'project' &&
        !isNonProjectWorkspaceRow(row) &&
        rootProject !== null &&
        projectIdentityOf(claim.hostId, claim.repoId) ===
          projectIdentityOf(rootProject.hostId, rootProject.repoId)
      )
    }
    if (owner !== MAIN_WINDOW_KEY) {
      expect(row.isArchived).toBe(false)
      expect(claimsByWindow.get(owner)?.claims.some(claimCovers)).toBe(true)
    } else if (!row.isArchived) {
      for (const entry of windowClaims) {
        expect(entry.claims.some(claimCovers)).toBe(false)
      }
    }
  }
}

export function checkState(
  claims: readonly WindowClaims[],
  rows: readonly Worktree[],
  roots: WorkspaceMembershipRoots,
  expected: Readonly<Record<string, string>>
): Map<WorkspaceIdentity, string> {
  const desired = desiredOwners(claims, rows, roots)
  expectOwners(desired, expected)
  assertOwnershipInvariants(claims, rows, desired, roots)
  return desired
}

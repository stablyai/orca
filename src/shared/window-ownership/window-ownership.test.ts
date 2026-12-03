import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { folderWorkspaceRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../workspace/identity/workspace-scope'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineageEdge,
  WorktreeLineage
} from '../worktree/lineage-types'
import {
  OWN_LINEAGE_STORE_KEY,
  type CrossStoreLineageView
} from '../worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../worktree/types'
import {
  isNonProjectWorkspaceRow,
  projectOfWorkspaceRow,
  resolveProjectMembershipRoots,
  type ProjectRef
} from './project-membership-roots'
import {
  assignWindowClaim,
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims
} from './window-claim-mutations'
import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord,
  type RestoreCatalogSnapshot
} from './window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  hasProjectClaim,
  parseWindowClaim,
  projectIdentityOf,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from './window-claims'
import {
  desiredOwners,
  diffWorkspaceOwners,
  ownerByWorkspaceRecord,
  ownerOf,
  parentWindowKeyOfClaim
} from './window-owner-resolution'

const EMPTY_VIEW = { activeWorkspace: null, activeRepoId: null } as const

function wt(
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

function folderRow(folderId: string, hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): Worktree {
  return wt(folderWorkspaceKey(folderId), folderWorkspaceRepoId('group-1'), { hostId })
}

function projClaim(repoId: string, hostId: ExecutionHostId = 'local'): ProjectWindowClaim {
  return { kind: 'project', hostId, repoId }
}

function wsClaim(
  workspaceKey: string,
  instanceId?: string,
  hostId: ExecutionHostId = 'local'
): WorkspaceWindowClaim {
  return instanceId !== undefined
    ? { kind: 'workspace', hostId, workspaceKey, instanceId }
    : { kind: 'workspace', hostId, workspaceKey }
}

function lineageEdge(child: Worktree, parent: Worktree): WorktreeLineage {
  return {
    worktreeId: child.id,
    worktreeInstanceId: child.instanceId ?? `${child.id}-inst`,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.instanceId ?? `${parent.id}-inst`,
    origin: 'orchestration',
    capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
    createdAt: 1
  }
}

function persisted(
  windowKey: string,
  kind: PersistedOwnershipWindowRecord['kind'],
  claims: readonly WindowClaim[],
  extra: { parentWindowKey?: string; v?: number } = {}
): PersistedOwnershipWindowRecord {
  return {
    windowKey,
    kind,
    ...(extra.parentWindowKey ? { parentWindowKey: extra.parentWindowKey } : {}),
    payload: { v: extra.v ?? 1, claims, view: EMPTY_VIEW }
  }
}

function applyDiff(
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
function assertOwnershipInvariants(
  windowClaims: readonly WindowClaims[],
  workspaces: readonly Worktree[],
  desired: ReadonlyMap<WorkspaceIdentity, string>,
  rootProjectByIdentity?: ReadonlyMap<WorkspaceIdentity, ProjectRef | null>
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
    const identity = workspaceIdentityOf(row.hostId ?? LOCAL_EXECUTION_HOST_ID, row.id)
    const owner = ownerOf(desired, identity)
    expect(owner.length).toBeGreaterThan(0)
    const rootProject =
      rootProjectByIdentity && rootProjectByIdentity.has(identity)
        ? (rootProjectByIdentity.get(identity) ?? null)
        : projectOfWorkspaceRow(row)

    const claimCovers = (claim: WindowClaim): boolean => {
      if (claim.kind === 'workspace') {
        return (
          workspaceIdentityOf(claim.hostId, claim.workspaceKey) === identity &&
          (claim.instanceId === undefined ||
            row.instanceId === undefined ||
            claim.instanceId === row.instanceId)
        )
      }
      if (claim.kind === 'project') {
        return (
          !isNonProjectWorkspaceRow(row) &&
          rootProject !== null &&
          projectIdentityOf(claim.hostId, claim.repoId) ===
            projectIdentityOf(rootProject.hostId, rootProject.repoId)
        )
      }
      return false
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

describe('window-ownership pure model', () => {
  it('1. pop out a workspace, then move it back', () => {
    const w1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const w2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    const rows = [w1, w2]
    const id1 = workspaceIdentityOf('local', w1.id)
    const id2 = workspaceIdentityOf('local', w2.id)

    const empty = new Map<WorkspaceIdentity, string>()
    const popped = assignWindowClaim([], 'win-ws-1', wsClaim(w1.id, 'i1'))
    const desiredPopped = desiredOwners(popped.windows, rows)
    expect(ownerOf(desiredPopped, id1)).toBe('win-ws-1')
    expect(ownerOf(desiredPopped, id2)).toBe('main')
    expect(ownerByWorkspaceRecord(desiredPopped)).toEqual({ [id1]: 'win-ws-1' })
    expect(diffWorkspaceOwners(empty, desiredPopped).changes).toEqual([
      { workspace: id1, fromWindowKey: 'main', toWindowKey: 'win-ws-1' }
    ])
    expect(applyDiff(empty, desiredPopped)).toEqual(desiredPopped)
    assertOwnershipInvariants(popped.windows, rows, desiredPopped)

    const returned = releaseWindowClaims(popped.windows, 'win-ws-1')
    expect(returned.windows).toEqual([])
    expect(returned.windowsToClose).toEqual(['win-ws-1'])
    const desiredReturned = desiredOwners(returned.windows, rows)
    expect(ownerOf(desiredReturned, id1)).toBe('main')
    expect(ownerOf(desiredReturned, id2)).toBe('main')
    expect(diffWorkspaceOwners(desiredPopped, desiredReturned).changes).toEqual([
      { workspace: id1, fromWindowKey: 'win-ws-1', toWindowKey: 'main' }
    ])
    expect(applyDiff(desiredPopped, desiredReturned)).toEqual(desiredReturned)
    assertOwnershipInvariants(returned.windows, rows, desiredReturned)
  })

  it('2. N1: workspace popped out of a popped-out project', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const a2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    const rows = [a1, a2]
    const id1 = workspaceIdentityOf('local', a1.id)
    const id2 = workspaceIdentityOf('local', a2.id)
    const roots = resolveProjectMembershipRoots({ rows })

    const proj = assignWindowClaim([], 'win-proj-a', projClaim('repoA'))
    const appliedProj = desiredOwners(proj.windows, rows, roots)
    expect(ownerOf(appliedProj, id1)).toBe('win-proj-a')
    expect(ownerOf(appliedProj, id2)).toBe('win-proj-a')

    const nested = assignWindowClaim(proj.windows, 'win-ws-a1', wsClaim(a1.id, 'i1'))
    expect(nested.windowsToClose).toEqual([])
    expect(
      parentWindowKeyOfClaim(nested.windows[1].claims[0], nested.windows, roots, 'win-ws-a1')
    ).toBe('win-proj-a')

    const desiredNested = desiredOwners(nested.windows, rows, roots)
    expect(ownerOf(desiredNested, id1)).toBe('win-ws-a1')
    expect(ownerOf(desiredNested, id2)).toBe('win-proj-a')
    expect(diffWorkspaceOwners(appliedProj, desiredNested).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'win-ws-a1', workspaces: [id1] }
    ])
    assertOwnershipInvariants(nested.windows, rows, desiredNested, roots)
  })

  it('3. N2: pop out a project whose workspace already has a window', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const a2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    const rows = [a1, a2]
    const id1 = workspaceIdentityOf('local', a1.id)
    const id2 = workspaceIdentityOf('local', a2.id)
    const roots = resolveProjectMembershipRoots({ rows })

    const wsOnly = assignWindowClaim([], 'win-ws-a1', wsClaim(a1.id, 'i1'))
    const appliedWs = desiredOwners(wsOnly.windows, rows, roots)
    const withProj = assignWindowClaim(wsOnly.windows, 'win-proj-a', projClaim('repoA'))
    const desired = desiredOwners(withProj.windows, rows, roots)

    expect(ownerOf(desired, id1)).toBe('win-ws-a1')
    expect(ownerOf(desired, id2)).toBe('win-proj-a')
    expect(diffWorkspaceOwners(appliedWs, desired).batches).toEqual([
      { fromWindowKey: 'main', toWindowKey: 'win-proj-a', workspaces: [id2] }
    ])
    assertOwnershipInvariants(withProj.windows, rows, desired, roots)
  })

  it('4. N3: close the project window while nested workspace window stays open', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const a2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    const rows = [a1, a2]
    const id1 = workspaceIdentityOf('local', a1.id)
    const id2 = workspaceIdentityOf('local', a2.id)
    const roots = resolveProjectMembershipRoots({ rows })

    let claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-ws-a1', wsClaim(a1.id, 'i1')).windows
    const appliedBefore = desiredOwners(claims, rows, roots)

    const afterClose = releaseWindowClaims(claims, 'win-proj-a')
    expect(afterClose.windowsToClose).toEqual(['win-proj-a'])
    const desiredAfter = desiredOwners(afterClose.windows, rows, roots)
    expect(ownerOf(desiredAfter, id1)).toBe('win-ws-a1')
    expect(ownerOf(desiredAfter, id2)).toBe('main')
    expect(diffWorkspaceOwners(appliedBefore, desiredAfter).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'main', workspaces: [id2] }
    ])
    assertOwnershipInvariants(afterClose.windows, rows, desiredAfter, roots)
  })

  it('5. W1-W3: child in B under parent in A follows A when popping A, B, or both (and cycles self-root)', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const childB = wt('repoB::/c', 'repoB', { instanceId: 'cb' })
    const grandChildC = wt('repoC::/gc', 'repoC', { instanceId: 'gc' })
    const standaloneB = wt('repoB::/s', 'repoB', { instanceId: 'sb' })
    const cyc1 = wt('repoA::/cyc1', 'repoA', { instanceId: 'c1' })
    const cyc2 = wt('repoB::/cyc2', 'repoB', { instanceId: 'c2' })
    const rows = [parentA, childB, grandChildC, standaloneB, cyc1, cyc2]
    const lineageById: Record<string, WorktreeLineage> = {
      [childB.id]: lineageEdge(childB, parentA),
      [grandChildC.id]: lineageEdge(grandChildC, childB),
      [cyc1.id]: lineageEdge(cyc1, cyc2),
      [cyc2.id]: lineageEdge(cyc2, cyc1)
    }
    const roots = resolveProjectMembershipRoots({ rows, lineageById })
    const id = (row: Worktree) => workspaceIdentityOf('local', row.id)

    const popA = assignWindowClaim([], 'win-a', projClaim('repoA'))
    const desiredA = desiredOwners(popA.windows, rows, roots)
    expect(ownerOf(desiredA, id(parentA))).toBe('win-a')
    expect(ownerOf(desiredA, id(childB))).toBe('win-a')
    expect(ownerOf(desiredA, id(grandChildC))).toBe('win-a')
    expect(ownerOf(desiredA, id(standaloneB))).toBe('main')
    expect(ownerOf(desiredA, id(cyc1))).toBe('win-a')
    expect(ownerOf(desiredA, id(cyc2))).toBe('main')
    assertOwnershipInvariants(popA.windows, rows, desiredA, roots)

    const popB = assignWindowClaim([], 'win-b', projClaim('repoB'))
    const desiredB = desiredOwners(popB.windows, rows, roots)
    expect(ownerOf(desiredB, id(parentA))).toBe('main')
    expect(ownerOf(desiredB, id(childB))).toBe('main')
    expect(ownerOf(desiredB, id(grandChildC))).toBe('main')
    expect(ownerOf(desiredB, id(standaloneB))).toBe('win-b')
    expect(ownerOf(desiredB, id(cyc1))).toBe('main')
    expect(ownerOf(desiredB, id(cyc2))).toBe('win-b')
    assertOwnershipInvariants(popB.windows, rows, desiredB, roots)

    const popBoth = assignWindowClaim(popA.windows, 'win-b', projClaim('repoB'))
    const desiredBoth = desiredOwners(popBoth.windows, rows, roots)
    expect(ownerOf(desiredBoth, id(parentA))).toBe('win-a')
    expect(ownerOf(desiredBoth, id(childB))).toBe('win-a')
    expect(ownerOf(desiredBoth, id(grandChildC))).toBe('win-a')
    expect(ownerOf(desiredBoth, id(standaloneB))).toBe('win-b')
    expect(ownerOf(desiredBoth, id(cyc1))).toBe('win-a')
    expect(ownerOf(desiredBoth, id(cyc2))).toBe('win-b')
    assertOwnershipInvariants(popBoth.windows, rows, desiredBoth, roots)
  })

  it('6. W4/W8: parent popped out as a workspace leaves child with A’s owner', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const childB = wt('repoB::/c', 'repoB', { instanceId: 'cb' })
    const rows = [parentA, childB]
    const roots = resolveProjectMembershipRoots({
      rows,
      lineageById: { [childB.id]: lineageEdge(childB, parentA) }
    })
    const idParent = workspaceIdentityOf('local', parentA.id)
    const idChild = workspaceIdentityOf('local', childB.id)

    const parentInWs = assignWindowClaim([], 'win-parent', wsClaim(parentA.id, 'pa'))
    expect(hasProjectClaim(parentInWs.windows)).toBe(false)
    const desiredMainA = desiredOwners(parentInWs.windows, rows, roots)
    expect(ownerOf(desiredMainA, idParent)).toBe('win-parent')
    expect(ownerOf(desiredMainA, idChild)).toBe('main')
    assertOwnershipInvariants(parentInWs.windows, rows, desiredMainA, roots)

    const withProjA = assignWindowClaim(parentInWs.windows, 'win-a', projClaim('repoA'))
    const desiredPoppedA = desiredOwners(withProjA.windows, rows, roots)
    expect(ownerOf(desiredPoppedA, idParent)).toBe('win-parent')
    expect(ownerOf(desiredPoppedA, idChild)).toBe('win-a')
    assertOwnershipInvariants(withProjA.windows, rows, desiredPoppedA, roots)
  })

  it('7. W6: re-parent changes the root; re-sorting changes nothing (I6) and archived parents still carry edges', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const archivedMid = wt('repoB::/mid', 'repoB', { instanceId: 'mid', isArchived: true })
    const parentB = wt('repoB::/p', 'repoB', { instanceId: 'pb' })
    const child = wt('repoC::/c', 'repoC', { instanceId: 'cc' })
    const rows = [parentA, archivedMid, parentB, child]
    const idChild = workspaceIdentityOf('local', child.id)

    let claims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-b', projClaim('repoB')).windows

    const lineageUnderA: Record<string, WorktreeLineage> = {
      [archivedMid.id]: lineageEdge(archivedMid, parentA),
      [child.id]: lineageEdge(child, archivedMid)
    }
    const rootsA = resolveProjectMembershipRoots({ rows, lineageById: lineageUnderA })
    const desiredA = desiredOwners(claims, rows, rootsA)
    expect(ownerOf(desiredA, idChild)).toBe('win-a')
    expect(ownerOf(desiredA, workspaceIdentityOf('local', archivedMid.id))).toBe('main')

    const reversedRows = rows.toReversed()
    const rootsReversed = resolveProjectMembershipRoots({
      rows: reversedRows,
      lineageById: lineageUnderA
    })
    const desiredReversed = desiredOwners(claims, reversedRows, rootsReversed)
    expect(diffWorkspaceOwners(desiredA, desiredReversed).changes).toEqual([])
    assertOwnershipInvariants(claims, reversedRows, desiredReversed, rootsReversed)

    const lineageUnderB: Record<string, WorktreeLineage> = {
      [archivedMid.id]: lineageEdge(archivedMid, parentA),
      [child.id]: lineageEdge(child, parentB)
    }
    const rootsB = resolveProjectMembershipRoots({ rows, lineageById: lineageUnderB })
    const desiredB = desiredOwners(claims, rows, rootsB)
    expect(ownerOf(desiredB, idChild)).toBe('win-b')
    expect(diffWorkspaceOwners(desiredA, desiredB).changes).toEqual([
      { workspace: idChild, fromWindowKey: 'win-a', toWindowKey: 'win-b' }
    ])
    assertOwnershipInvariants(claims, rows, desiredB, rootsB)
  })

  it('8. N6: new workspace in a claimed project (with and without cross-project parent) starts in the project window', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const newInA = wt('repoA::/new', 'repoA', { instanceId: 'na' })
    const newChildInB = wt('repoB::/new-child', 'repoB', { instanceId: 'nb' })

    const claims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    const appliedBefore = desiredOwners(
      claims,
      [parentA],
      resolveProjectMembershipRoots({ rows: [parentA] })
    )

    const afterRows = [parentA, newInA, newChildInB]
    const afterRoots = resolveProjectMembershipRoots({
      rows: afterRows,
      lineageById: { [newChildInB.id]: lineageEdge(newChildInB, parentA) }
    })
    const desiredAfter = desiredOwners(claims, afterRows, afterRoots)

    const idNewA = workspaceIdentityOf('local', newInA.id)
    const idNewB = workspaceIdentityOf('local', newChildInB.id)
    expect(ownerOf(desiredAfter, idNewA)).toBe('win-a')
    expect(ownerOf(desiredAfter, idNewB)).toBe('win-a')
    expect(diffWorkspaceOwners(appliedBefore, desiredAfter).batches).toEqual([
      { fromWindowKey: 'main', toWindowKey: 'win-a', workspaces: [idNewA, idNewB] }
    ])
    assertOwnershipInvariants(claims, afterRows, desiredAfter, afterRoots)
  })

  it('9. W10: folder root and floating terminal are never taken by a project window', () => {
    const folder = folderRow('notes')
    const childInRepoA = wt('repoA::/under-folder', 'repoA', { instanceId: 'uf' })
    const floating = wt(FLOATING_TERMINAL_WORKTREE_ID, '')
    const rows = [folder, childInRepoA, floating]

    const folderEdgeByChild = new Map<string, WorkspaceLineageEdge>([
      [
        childInRepoA.id,
        {
          parentWorkspaceKey: folderWorkspaceKey('notes'),
          parentInstanceId: 'notes',
          childInstanceId: 'uf'
        }
      ]
    ])
    const roots = resolveProjectMembershipRoots({
      rows,
      folderRecordOf: (row) => folderEdgeByChild.get(row.id)
    })

    const projClaims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    const desired = desiredOwners(projClaims, rows, roots)
    expect(ownerOf(desired, workspaceIdentityOf('local', folder.id))).toBe('main')
    expect(ownerOf(desired, workspaceIdentityOf('local', childInRepoA.id))).toBe('main')
    expect(ownerOf(desired, workspaceIdentityOf('local', FLOATING_TERMINAL_WORKTREE_ID))).toBe(
      'main'
    )
    assertOwnershipInvariants(projClaims, rows, desired, roots)

    let wsClaims = assignWindowClaim(projClaims, 'win-folder', wsClaim(folder.id)).windows
    wsClaims = assignWindowClaim(
      wsClaims,
      'win-float',
      wsClaim(FLOATING_TERMINAL_WORKTREE_ID)
    ).windows
    const desiredWithWs = desiredOwners(wsClaims, rows, roots)
    expect(ownerOf(desiredWithWs, workspaceIdentityOf('local', folder.id))).toBe('win-folder')
    expect(
      ownerOf(desiredWithWs, workspaceIdentityOf('local', FLOATING_TERMINAL_WORKTREE_ID))
    ).toBe('win-float')
    expect(ownerOf(desiredWithWs, workspaceIdentityOf('local', childInRepoA.id))).toBe('main')
    assertOwnershipInvariants(wsClaims, rows, desiredWithWs, roots)
  })

  it('10. W12 & W15: same repo id on two hosts stays isolated; cross-store child follows root project', () => {
    const localW = wt('orca::/local-w', 'orca', { hostId: 'local', instanceId: 'loc-1' })
    const sshW = wt('orca::/remote-w', 'orca', { hostId: 'ssh:build-box', instanceId: 'ssh-1' })
    const pairedChild = wt('repoB::/server-child', 'repoB', {
      hostId: 'runtime:env-1',
      runtimeOwnerEnvironmentId: 'env-1',
      instanceId: 'srv-1'
    })
    const rows = [localW, sshW, pairedChild]

    const crossStoreRecord: CrossStoreWorkspaceLineage = {
      childWorkspaceKey: worktreeWorkspaceKey(pairedChild.id),
      childInstanceId: 'srv-1',
      parent: {
        installationId: 'install-local',
        workspaceKey: worktreeWorkspaceKey(localW.id),
        instanceId: 'loc-1'
      },
      origin: 'orchestration',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    }
    const crossStoreLineage: CrossStoreLineageView = new Map([
      [OWN_LINEAGE_STORE_KEY, { installationId: 'install-local', crossStoreLineageByChildKey: {} }],
      [
        'env-1',
        {
          installationId: 'install-env-1',
          crossStoreLineageByChildKey: { [crossStoreRecord.childWorkspaceKey]: crossStoreRecord }
        }
      ]
    ])
    const roots = resolveProjectMembershipRoots({ rows, crossStoreLineage })

    const sshProj = assignWindowClaim([], 'win-ssh-orca', projClaim('orca', 'ssh:build-box'))
    const desiredSsh = desiredOwners(sshProj.windows, rows, roots)
    expect(ownerOf(desiredSsh, workspaceIdentityOf('ssh:build-box', sshW.id))).toBe('win-ssh-orca')
    expect(ownerOf(desiredSsh, workspaceIdentityOf('local', localW.id))).toBe('main')
    expect(ownerOf(desiredSsh, workspaceIdentityOf('runtime:env-1', pairedChild.id))).toBe('main')
    assertOwnershipInvariants(sshProj.windows, rows, desiredSsh, roots)

    const bothProj = assignWindowClaim(
      sshProj.windows,
      'win-local-orca',
      projClaim('orca', 'local')
    )
    const desiredBoth = desiredOwners(bothProj.windows, rows, roots)
    expect(ownerOf(desiredBoth, workspaceIdentityOf('local', localW.id))).toBe('win-local-orca')
    expect(ownerOf(desiredBoth, workspaceIdentityOf('runtime:env-1', pairedChild.id))).toBe(
      'win-local-orca'
    )
    expect(ownerOf(desiredBoth, workspaceIdentityOf('ssh:build-box', sshW.id))).toBe('win-ssh-orca')
    assertOwnershipInvariants(bothProj.windows, rows, desiredBoth, roots)
  })

  it('11. W16: archiving drops workspace claim and removes project membership', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1', isArchived: true })
    const a2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2', isArchived: true })
    const a3 = wt('repoA::/a3', 'repoA', { instanceId: 'i3', isArchived: false })
    const rows = [a1, a2, a3]
    const roots = resolveProjectMembershipRoots({ rows })

    let claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-ws-a1', wsClaim(a1.id, 'i1')).windows

    const desiredBeforePrune = desiredOwners(claims, rows, roots)
    expect(ownerOf(desiredBeforePrune, workspaceIdentityOf('local', a1.id))).toBe('main')
    expect(ownerOf(desiredBeforePrune, workspaceIdentityOf('local', a2.id))).toBe('main')
    expect(ownerOf(desiredBeforePrune, workspaceIdentityOf('local', a3.id))).toBe('win-proj-a')

    const pruned = pruneStaleClaimsForRows(claims, rows)
    expect(pruned.windowsToClose).toEqual(['win-ws-a1'])
    expect(pruned.windows.map((w) => w.windowKey)).toEqual(['win-proj-a'])
    const desiredAfterPrune = desiredOwners(pruned.windows, rows, roots)
    expect(ownerOf(desiredAfterPrune, workspaceIdentityOf('local', a1.id))).toBe('main')
    expect(ownerOf(desiredAfterPrune, workspaceIdentityOf('local', a2.id))).toBe('main')
    expect(ownerOf(desiredAfterPrune, workspaceIdentityOf('local', a3.id))).toBe('win-proj-a')
    assertOwnershipInvariants(pruned.windows, rows, desiredAfterPrune, roots)

    const unarchivedRows = rows.map((row) => ({ ...row, isArchived: false }))
    const desiredUnarchived = desiredOwners(pruned.windows, unarchivedRows, roots)
    expect(ownerOf(desiredUnarchived, workspaceIdentityOf('local', a1.id))).toBe('win-proj-a')
    expect(ownerOf(desiredUnarchived, workspaceIdentityOf('local', a2.id))).toBe('win-proj-a')
    assertOwnershipInvariants(pruned.windows, unarchivedRows, desiredUnarchived, roots)
  })

  it('12. W20: same path with new instance id drops workspace claim and places by membership', () => {
    const recreated = wt('repoA::/a1', 'repoA', { instanceId: 'inst-2' })
    const noInstanceRow = wt('repoA::/legacy', 'repoA')
    const rows = [recreated, noInstanceRow]
    const roots = resolveProjectMembershipRoots({ rows })
    const idRecreated = workspaceIdentityOf('local', recreated.id)
    const idLegacy = workspaceIdentityOf('local', noInstanceRow.id)

    let claims = assignWindowClaim([], 'win-ws-old', wsClaim(recreated.id, 'inst-1')).windows
    claims = assignWindowClaim(
      claims,
      'win-ws-legacy',
      wsClaim(noInstanceRow.id, 'inst-old')
    ).windows

    const prunedMain = pruneStaleClaimsForRows(claims, rows)
    expect(prunedMain.windowsToClose).toEqual(['win-ws-old'])
    const desiredMain = desiredOwners(prunedMain.windows, rows, roots)
    expect(ownerOf(desiredMain, idRecreated)).toBe('main')
    expect(ownerOf(desiredMain, idLegacy)).toBe('win-ws-legacy')
    assertOwnershipInvariants(prunedMain.windows, rows, desiredMain, roots)

    const withProjA = assignWindowClaim(claims, 'win-proj-a', projClaim('repoA')).windows
    const prunedWithProj = pruneStaleClaimsForRows(withProjA, rows)
    expect(prunedWithProj.windowsToClose).toEqual(['win-ws-old'])
    const desiredWithProj = desiredOwners(prunedWithProj.windows, rows, roots)
    expect(ownerOf(desiredWithProj, idRecreated)).toBe('win-proj-a')
    expect(ownerOf(desiredWithProj, idLegacy)).toBe('win-ws-legacy')
    assertOwnershipInvariants(prunedWithProj.windows, rows, desiredWithProj, roots)
  })

  it('13. N8/W18: repo removed drops project claim and all nested workspace claims on that host only', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const a2 = wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    const b1 = wt('repoB::/b1', 'repoB', { instanceId: 'b1' })
    const sshA = wt('repoA::/remote', 'repoA', { hostId: 'ssh:box', instanceId: 'sa' })

    let claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-ws-a1', wsClaim(a1.id, 'i1')).windows
    claims = assignWindowClaim(claims, 'win-ws-a2', wsClaim(a2.id, 'i2')).windows
    claims = assignWindowClaim(claims, 'win-ws-b1', wsClaim(b1.id, 'b1')).windows
    claims = assignWindowClaim(claims, 'win-ssh-a', projClaim('repoA', 'ssh:box')).windows

    const afterRemove = dropClaimsForItemGone(claims, {
      kind: 'project',
      hostId: 'local',
      repoId: 'repoA'
    })
    expect(afterRemove.windowsToClose).toEqual(['win-proj-a', 'win-ws-a1', 'win-ws-a2'])
    expect(afterRemove.windows.map((w) => w.windowKey)).toEqual(['win-ws-b1', 'win-ssh-a'])

    const remainingRows = [b1, sshA]
    const desired = desiredOwners(afterRemove.windows, remainingRows)
    expect(ownerOf(desired, workspaceIdentityOf('local', b1.id))).toBe('win-ws-b1')
    expect(ownerOf(desired, workspaceIdentityOf('ssh:box', sshA.id))).toBe('win-ssh-a')
    assertOwnershipInvariants(afterRemove.windows, remainingRows, desired)

    const afterSingleWs = dropClaimsForItemGone(claims, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: a1.id
    })
    expect(afterSingleWs.windowsToClose).toEqual(['win-ws-a1'])
    expect(afterSingleWs.windows.some((w) => w.windowKey === 'win-proj-a')).toBe(true)
  })

  it('14. N7: restore pruning runs parents first, drops dangling/group/bad-version, keeps orphaned child and paired hosts', () => {
    const catalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set([projectIdentityOf('local', 'repoA')]),
      existingFolderWorkspaces: new Set([
        workspaceIdentityOf('local', folderWorkspaceKey('f-live'))
      ]),
      knownInstanceIdByWorkspace: new Map([
        [workspaceIdentityOf('local', 'repoA::/stale'), 'inst-new']
      ])
    }

    const records: PersistedOwnershipWindowRecord[] = [
      persisted('win-child-ok', 'workspace', [wsClaim('repoA::/a1', 'i1')], {
        parentWindowKey: 'win-proj-ok'
      }),
      persisted('win-child-orphan', 'workspace', [wsClaim('repoA::/a2')], {
        parentWindowKey: 'win-bad-version'
      }),
      persisted('win-proj-ok', 'project', [projClaim('repoA')]),
      persisted('win-proj-gone', 'project', [projClaim('repoGone')]),
      persisted('win-paired-proj', 'project', [projClaim('offlineRepo', 'runtime:box-1')]),
      persisted('win-folder-live', 'workspace', [wsClaim(folderWorkspaceKey('f-live'))]),
      persisted('win-folder-gone', 'workspace', [wsClaim(folderWorkspaceKey('f-gone'))]),
      persisted('win-float', 'workspace', [wsClaim(FLOATING_TERMINAL_WORKTREE_ID)]),
      persisted('win-stale-inst', 'workspace', [wsClaim('repoA::/stale', 'inst-old')]),
      persisted('win-group', 'workspace', [
        { kind: 'group', hostId: 'local', workspaceKey: 'repoA::/a1', groupId: 'g1' }
      ]),
      persisted('win-bad-version', 'project', [projClaim('repoA')], { v: 2 }),
      persisted('win-dup-a1', 'workspace', [wsClaim('repoA::/a1')]),
      persisted('win-tab', 'tab', [])
    ]

    const result = pruneRestoredWindowClaims(records, catalog)
    expect(result.restorable.map((r) => r.windowKey)).toEqual([
      'win-proj-ok',
      'win-paired-proj',
      'win-child-ok',
      'win-child-orphan',
      'win-folder-live',
      'win-float'
    ])
    expect(result.restorable.find((r) => r.windowKey === 'win-child-ok')?.parentWindowKey).toBe(
      'win-proj-ok'
    )
    expect(
      result.restorable.find((r) => r.windowKey === 'win-child-orphan')?.parentWindowKey
    ).toBeUndefined()
    expect(result.prunedWindowKeys).toEqual(
      expect.arrayContaining([
        'win-proj-gone',
        'win-folder-gone',
        'win-stale-inst',
        'win-group',
        'win-bad-version',
        'win-dup-a1',
        'win-tab'
      ])
    )

    const knownRows = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA'),
      folderRow('f-live')
    ]
    const reserved = desiredOwners(result.windowClaims, knownRows)
    expect(ownerOf(reserved, workspaceIdentityOf('local', 'repoA::/a1'))).toBe('win-child-ok')
    expect(ownerOf(reserved, workspaceIdentityOf('local', 'repoA::/a2'))).toBe('win-child-orphan')
    expect(ownerOf(reserved, workspaceIdentityOf('local', FLOATING_TERMINAL_WORKTREE_ID))).toBe(
      'win-float'
    )
    assertOwnershipInvariants(result.windowClaims, knownRows, reserved)
  })

  it('15. claiming an item another window holds moves it and marks an emptied window to close', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const floating = wt(FLOATING_TERMINAL_WORKTREE_ID, '')
    const rows = [a1, floating]

    let state = assignWindowClaim([], 'win-1', wsClaim(a1.id, 'i1')).windows
    state = assignWindowClaim(state, 'win-1', wsClaim(FLOATING_TERMINAL_WORKTREE_ID)).windows

    const movedSecondary = assignWindowClaim(state, 'win-2', wsClaim(FLOATING_TERMINAL_WORKTREE_ID))
    expect(movedSecondary.windowsToClose).toEqual([])
    expect(movedSecondary.windows.find((w) => w.windowKey === 'win-1')?.claims).toHaveLength(1)
    expect(movedSecondary.windows.find((w) => w.windowKey === 'win-2')?.claims).toHaveLength(1)
    assertOwnershipInvariants(
      movedSecondary.windows,
      rows,
      desiredOwners(movedSecondary.windows, rows)
    )

    const movedPrimary = assignWindowClaim(movedSecondary.windows, 'win-3', wsClaim(a1.id, 'i1'))
    expect(movedPrimary.windowsToClose).toEqual(['win-1'])
    expect(movedPrimary.windows.some((w) => w.windowKey === 'win-1')).toBe(false)
    const desired = desiredOwners(movedPrimary.windows, rows)
    expect(ownerOf(desired, workspaceIdentityOf('local', a1.id))).toBe('win-3')
    expect(ownerOf(desired, workspaceIdentityOf('local', FLOATING_TERMINAL_WORKTREE_ID))).toBe(
      'win-2'
    )

    expect(assignWindowClaim(movedPrimary.windows, 'main', wsClaim(a1.id)).windows).toBe(
      movedPrimary.windows
    )
    expect(
      assignWindowClaim(movedPrimary.windows, 'win-4', {
        kind: 'group',
        hostId: 'local',
        workspaceKey: a1.id,
        groupId: 'g1'
      }).windows
    ).toBe(movedPrimary.windows)
    assertOwnershipInvariants(movedPrimary.windows, rows, desired)
  })

  it('16. payload codec round trip is identity and malformed or group inputs are unrestorable', () => {
    const projectPayload: WindowOwnershipPayload = {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [projClaim('repoA', 'ssh:build-box')],
      view: {
        activeWorkspace: { hostId: 'ssh:build-box', workspaceKey: 'repoA::/work' },
        activeRepoId: 'repoA'
      }
    }
    const workspacePayload: WindowOwnershipPayload = {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [wsClaim('repoA::/a1', 'inst-1'), wsClaim(FLOATING_TERMINAL_WORKTREE_ID)],
      view: EMPTY_VIEW
    }

    for (const payload of [projectPayload, workspacePayload]) {
      const encoded: unknown = JSON.parse(JSON.stringify(encodeWindowOwnershipPayload(payload)))
      expect(decodeWindowOwnershipPayload(encoded)).toEqual(payload)
    }

    const groupClaim = {
      kind: 'group',
      hostId: 'local',
      workspaceKey: 'repoA::/a1',
      groupId: 'group-1'
    }
    expect(parseWindowClaim(groupClaim)).toEqual(groupClaim)

    const invalidInputs: unknown[] = [
      null,
      undefined,
      'not-an-object',
      [],
      { v: 2, claims: projectPayload.claims, view: projectPayload.view },
      { v: '1', claims: projectPayload.claims, view: projectPayload.view },
      { v: 1, claims: [], view: projectPayload.view },
      { v: 1, claims: [groupClaim], view: projectPayload.view },
      { v: 1, claims: [projClaim('repoA'), projClaim('repoA')], view: EMPTY_VIEW },
      {
        v: 1,
        claims: [{ kind: 'project', hostId: 'bogus-host', repoId: 'repoA' }],
        view: EMPTY_VIEW
      },
      {
        v: 1,
        claims: [{ kind: 'project', hostId: 'runtime:unresolved-owner', repoId: 'repoA' }],
        view: EMPTY_VIEW
      },
      {
        v: 1,
        claims: [{ kind: 'project', hostId: 'local', repoId: folderWorkspaceRepoId('g1') }],
        view: EMPTY_VIEW
      },
      {
        v: 1,
        claims: [
          { kind: 'workspace', hostId: 'local', workspaceKey: 'repoA::/a1', instanceId: '' }
        ],
        view: EMPTY_VIEW
      },
      {
        v: 1,
        claims: projectPayload.claims,
        view: {
          activeWorkspace: { hostId: ' local ', workspaceKey: 'repoA::/a1' },
          activeRepoId: null
        }
      },
      { v: 1, claims: projectPayload.claims, view: { activeWorkspace: null, activeRepoId: '' } }
    ]
    for (const invalid of invalidInputs) {
      expect(decodeWindowOwnershipPayload(invalid)).toBeNull()
    }

    const decodedClaims: WindowClaims[] = [
      { windowKey: 'win-proj', claims: projectPayload.claims },
      { windowKey: 'win-ws', claims: workspacePayload.claims }
    ]
    const rows = [
      wt('repoA::/work', 'repoA', { hostId: 'ssh:build-box' }),
      wt('repoA::/a1', 'repoA', { hostId: 'local', instanceId: 'inst-1' }),
      wt(FLOATING_TERMINAL_WORKTREE_ID, '', { hostId: 'local' })
    ]
    assertOwnershipInvariants(decodedClaims, rows, desiredOwners(decodedClaims, rows))
  })
})

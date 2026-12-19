import { describe, expect, it } from 'vitest'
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
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveLineageRootsFromParents,
  resolveWindowClaimMembershipRoots,
  resolveWorkspaceMembershipRoots,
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
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  hasProjectClaim,
  parseWindowClaim,
  projectIdentityOf,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from './window-claims'
import {
  desiredOwners,
  diffWorkspaceOwners,
  ownerByWorkspaceRecord,
  ownerOf,
  parentWindowKeyOfClaim
} from './window-owner-resolution'
import {
  EMPTY_ROOTS,
  EMPTY_VIEW,
  applyDiff,
  checkState,
  expectOwners,
  folderRow,
  lineageEdge,
  persisted,
  projClaim,
  wsClaim,
  wsId,
  wt
} from './window-ownership.test-fixture'

describe('window-ownership pure model', () => {
  it('1. pop out a workspace, then move it back', () => {
    const [w1, w2] = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    ]
    const rows = [w1, w2]
    const [id1, id2] = [wsId(w1.id), wsId(w2.id)]
    const empty = new Map<WorkspaceIdentity, string>()

    const popped = assignWindowClaim([], 'win-ws-1', wsClaim(w1.id, 'i1'))
    const desiredPopped = checkState(popped.windows, rows, EMPTY_ROOTS, {
      [id1]: 'win-ws-1',
      [id2]: 'main'
    })
    expect(ownerByWorkspaceRecord(desiredPopped)).toEqual({ [id1]: 'win-ws-1' })
    expect(diffWorkspaceOwners(empty, desiredPopped).changes).toEqual([
      { workspace: id1, fromWindowKey: 'main', toWindowKey: 'win-ws-1' }
    ])
    expect(applyDiff(empty, desiredPopped)).toEqual(desiredPopped)

    const returned = releaseWindowClaims(popped.windows, 'win-ws-1')
    expect(returned.windows).toEqual([])
    expect(returned.windowsToClose).toEqual(['win-ws-1'])
    const desiredReturned = checkState(returned.windows, rows, EMPTY_ROOTS, {
      [id1]: 'main',
      [id2]: 'main'
    })
    expect(diffWorkspaceOwners(desiredPopped, desiredReturned).changes).toEqual([
      { workspace: id1, fromWindowKey: 'win-ws-1', toWindowKey: 'main' }
    ])
    expect(applyDiff(desiredPopped, desiredReturned)).toEqual(desiredReturned)
  })

  it('2. N1: workspace popped out of a popped-out project', () => {
    const [a1, a2] = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    ]
    const rows = [a1, a2]
    const [id1, id2] = [wsId(a1.id), wsId(a2.id)]
    const roots = resolveWorkspaceMembershipRoots({ rows })

    const proj = assignWindowClaim([], 'win-proj-a', projClaim('repoA'))
    const appliedProj = checkState(proj.windows, rows, roots, {
      [id1]: 'win-proj-a',
      [id2]: 'win-proj-a'
    })
    // F1: missing root entries never silently fall back to the row's own repo.
    expect(ownerOf(desiredOwners(proj.windows, rows, EMPTY_ROOTS), id1)).toBe('main')

    const nested = assignWindowClaim(proj.windows, 'win-ws-a1', wsClaim(a1.id, 'i1'))
    expect(nested.windowsToClose).toEqual([])
    const nestedClaim = nested.windows[1].claims[0]
    expect(parentWindowKeyOfClaim(nestedClaim, nested.windows, roots, 'win-ws-a1')).toBe(
      'win-proj-a'
    )
    expect(
      parentWindowKeyOfClaim(nestedClaim, nested.windows, EMPTY_ROOTS, 'win-ws-a1')
    ).toBeUndefined()

    const desiredNested = checkState(nested.windows, rows, roots, {
      [id1]: 'win-ws-a1',
      [id2]: 'win-proj-a'
    })
    expect(diffWorkspaceOwners(appliedProj, desiredNested).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'win-ws-a1', workspaces: [id1] }
    ])
  })

  it('3. N2: pop out a project whose workspace already has a window', () => {
    const [a1, a2] = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    ]
    const rows = [a1, a2]
    const [id1, id2] = [wsId(a1.id), wsId(a2.id)]
    const roots = resolveWorkspaceMembershipRoots({ rows })

    const wsOnly = assignWindowClaim([], 'win-ws-a1', wsClaim(a1.id, 'i1'))
    const appliedWs = desiredOwners(wsOnly.windows, rows, roots)
    const withProj = assignWindowClaim(wsOnly.windows, 'win-proj-a', projClaim('repoA'))
    const desired = checkState(withProj.windows, rows, roots, {
      [id1]: 'win-ws-a1',
      [id2]: 'win-proj-a'
    })
    expect(diffWorkspaceOwners(appliedWs, desired).batches).toEqual([
      { fromWindowKey: 'main', toWindowKey: 'win-proj-a', workspaces: [id2] }
    ])
  })

  it('4. N3: close project window with nested workspace open; multi-batch diff splits by (from, to)', () => {
    const rows = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' }),
      wt('repoA::/a3', 'repoA', { instanceId: 'i3' })
    ]
    const [id1, id2, id3] = rows.map((r) => wsId(r.id))
    const roots = resolveWorkspaceMembershipRoots({ rows })

    const projOnly = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    const appliedProj = desiredOwners(projOnly, rows, roots)
    const claims = assignWindowClaim(projOnly, 'win-ws-a1', wsClaim(rows[0].id, 'i1')).windows
    const appliedBefore = desiredOwners(claims, rows, roots)

    const afterClose = releaseWindowClaims(claims, 'win-proj-a')
    expect(afterClose.windowsToClose).toEqual(['win-proj-a'])
    const desiredAfter = checkState(afterClose.windows, rows, roots, {
      [id1]: 'win-ws-a1',
      [id2]: 'main',
      [id3]: 'main'
    })
    expect(diffWorkspaceOwners(appliedBefore, desiredAfter).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'main', workspaces: [id2, id3] }
    ])
    // F4: diff with multiple (from, to) pairs groups each pair into its own batch.
    expect(diffWorkspaceOwners(appliedProj, desiredAfter).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'win-ws-a1', workspaces: [id1] },
      { fromWindowKey: 'win-proj-a', toWindowKey: 'main', workspaces: [id2, id3] }
    ])
    expect(applyDiff(appliedProj, desiredAfter)).toEqual(desiredAfter)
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
    const roots = resolveWorkspaceMembershipRoots({ rows, lineageById })
    const [pA, cB, gcC, sB, k1, k2] = rows.map((r) => wsId(r.id))

    const rawCyclicRoots = resolveLineageRootsFromParents(
      new Map([
        [k1, cyc1],
        [k2, cyc2]
      ]),
      new Map([
        [k1, cyc2],
        [k2, cyc1]
      ])
    )
    expect([rawCyclicRoots.get(k1), rawCyclicRoots.get(k2)]).toEqual([cyc1, cyc2])

    const popA = assignWindowClaim([], 'win-a', projClaim('repoA'))
    checkState(popA.windows, rows, roots, {
      [pA]: 'win-a',
      [cB]: 'win-a',
      [gcC]: 'win-a',
      [sB]: 'main',
      [k1]: 'win-a',
      [k2]: 'main'
    })
    const popB = assignWindowClaim([], 'win-b', projClaim('repoB'))
    checkState(popB.windows, rows, roots, {
      [pA]: 'main',
      [cB]: 'main',
      [gcC]: 'main',
      [sB]: 'win-b',
      [k1]: 'main',
      [k2]: 'win-b'
    })
    const popBoth = assignWindowClaim(popA.windows, 'win-b', projClaim('repoB'))
    checkState(popBoth.windows, rows, roots, {
      [pA]: 'win-a',
      [cB]: 'win-a',
      [gcC]: 'win-a',
      [sB]: 'win-b',
      [k1]: 'win-a',
      [k2]: 'win-b'
    })
  })

  it('6. parent popped out as a workspace carries its descendants even when project A is also popped out', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const otherA = wt('repoA::/o', 'repoA', { instanceId: 'oa' })
    const childB = wt('repoB::/c', 'repoB', { instanceId: 'cb' })
    const rows = [parentA, otherA, childB]
    const lineageById = { [childB.id]: lineageEdge(childB, parentA) }
    const [idParent, idOther, idChild] = [wsId(parentA.id), wsId(otherA.id), wsId(childB.id)]

    const parentInWs = assignWindowClaim([], 'win-parent', wsClaim(parentA.id, 'pa'))
    expect(hasProjectClaim(parentInWs.windows)).toBe(false)
    const rootsWs = resolveWindowClaimMembershipRoots({ rows, lineageById }, parentInWs.windows)
    checkState(parentInWs.windows, rows, rootsWs, {
      [idParent]: 'win-parent',
      [idOther]: 'main',
      [idChild]: 'win-parent'
    })

    const withProjA = assignWindowClaim(parentInWs.windows, 'win-a', projClaim('repoA'))
    const rootsBoth = resolveWindowClaimMembershipRoots({ rows, lineageById }, withProjA.windows)
    checkState(withProjA.windows, rows, rootsBoth, {
      [idParent]: 'win-parent',
      [idOther]: 'win-a',
      [idChild]: 'win-parent'
    })

    const closedParent = releaseWindowClaims(withProjA.windows, 'win-parent')
    const rootsAfterClose = resolveWindowClaimMembershipRoots(
      { rows, lineageById },
      closedParent.windows
    )
    checkState(closedParent.windows, rows, rootsAfterClose, {
      [idParent]: 'win-a',
      [idOther]: 'win-a',
      [idChild]: 'win-a'
    })
  })

  it('7. W6: re-parent changes root; re-sorting changes nothing (I6) and archived parents carry edges', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const archivedMid = wt('repoB::/mid', 'repoB', { instanceId: 'mid', isArchived: true })
    const parentB = wt('repoB::/p', 'repoB', { instanceId: 'pb' })
    const child = wt('repoC::/c', 'repoC', { instanceId: 'cc' })
    const rows = [parentA, archivedMid, parentB, child]
    const idChild = wsId(child.id)

    let claims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-b', projClaim('repoB')).windows

    const lineageUnderA: Record<string, WorktreeLineage> = {
      [archivedMid.id]: lineageEdge(archivedMid, parentA),
      [child.id]: lineageEdge(child, archivedMid)
    }
    const desiredA = checkState(
      claims,
      rows,
      resolveWorkspaceMembershipRoots({ rows, lineageById: lineageUnderA }),
      { [idChild]: 'win-a', [wsId(archivedMid.id)]: 'main' }
    )

    const reversedRows = rows.toReversed()
    const desiredReversed = checkState(
      claims,
      reversedRows,
      resolveWorkspaceMembershipRoots({ rows: reversedRows, lineageById: lineageUnderA }),
      { [idChild]: 'win-a', [wsId(archivedMid.id)]: 'main' }
    )
    expect(diffWorkspaceOwners(desiredA, desiredReversed).changes).toEqual([])

    const lineageUnderB: Record<string, WorktreeLineage> = {
      [archivedMid.id]: lineageEdge(archivedMid, parentA),
      [child.id]: lineageEdge(child, parentB)
    }
    const desiredB = checkState(
      claims,
      rows,
      resolveWorkspaceMembershipRoots({ rows, lineageById: lineageUnderB }),
      { [idChild]: 'win-b' }
    )
    expect(diffWorkspaceOwners(desiredA, desiredB).changes).toEqual([
      { workspace: idChild, fromWindowKey: 'win-a', toWindowKey: 'win-b' }
    ])
  })

  it('8. N6: new workspace in a claimed project (with and without cross-project parent) starts in project window', () => {
    const parentA = wt('repoA::/p', 'repoA', { instanceId: 'pa' })
    const newInA = wt('repoA::/new', 'repoA', { instanceId: 'na' })
    const newChildInB = wt('repoB::/new-child', 'repoB', { instanceId: 'nb' })

    const claims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    const appliedBefore = desiredOwners(
      claims,
      [parentA],
      resolveWorkspaceMembershipRoots({ rows: [parentA] })
    )

    const afterRows = [parentA, newInA, newChildInB]
    const afterRoots = resolveWorkspaceMembershipRoots({
      rows: afterRows,
      lineageById: { [newChildInB.id]: lineageEdge(newChildInB, parentA) }
    })
    const [idNewA, idNewB] = [wsId(newInA.id), wsId(newChildInB.id)]
    const desiredAfter = checkState(claims, afterRows, afterRoots, {
      [idNewA]: 'win-a',
      [idNewB]: 'win-a'
    })
    expect(diffWorkspaceOwners(appliedBefore, desiredAfter).batches).toEqual([
      { fromWindowKey: 'main', toWindowKey: 'win-a', workspaces: [idNewA, idNewB] }
    ])
  })

  it('9. W10: folder root and floating terminal are never taken by a project window', () => {
    const folder = folderRow('notes')
    const childInRepoA = wt('repoA::/under-folder', 'repoA', { instanceId: 'uf' })
    const floating = wt(FLOATING_TERMINAL_WORKTREE_ID, '')
    const rows = [folder, childInRepoA, floating]
    const [idFolder, idChild, idFloat] = rows.map((r) => wsId(r.id))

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
    const roots = resolveWorkspaceMembershipRoots({
      rows,
      folderRecordOf: (row) => folderEdgeByChild.get(row.id)
    })

    const projClaims = assignWindowClaim([], 'win-a', projClaim('repoA')).windows
    checkState(projClaims, rows, roots, {
      [idFolder]: 'main',
      [idChild]: 'main',
      [idFloat]: 'main'
    })
    const forcedRoots = {
      projectByIdentity: new Map<WorkspaceIdentity, ProjectRef | null>([
        [idFolder, { hostId: 'local', repoId: 'repoA' }],
        [idFloat, { hostId: 'local', repoId: 'repoA' }]
      ]),
      botHomeByIdentity: EMPTY_WORKSPACE_MEMBERSHIP_ROOTS.botHomeByIdentity
    }
    expect(ownerOf(desiredOwners(projClaims, rows, forcedRoots), idFolder)).toBe('main')

    let wsClaims = assignWindowClaim(projClaims, 'win-folder', wsClaim(folder.id)).windows
    wsClaims = assignWindowClaim(
      wsClaims,
      'win-float',
      wsClaim(FLOATING_TERMINAL_WORKTREE_ID)
    ).windows
    checkState(wsClaims, rows, roots, {
      [idFolder]: 'win-folder',
      [idFloat]: 'win-float',
      [idChild]: 'main'
    })
  })

  it('10. W12 & W15: same repo/workspace key on two hosts stay isolated; cross-store child follows root', () => {
    const sharedKey = 'orca::/same-path'
    const localW = wt(sharedKey, 'orca', { hostId: 'local', instanceId: 'loc-1' })
    const sshW = wt(sharedKey, 'orca', { hostId: 'ssh:build-box', instanceId: 'ssh-1' })
    const pairedChild = wt('repoB::/server-child', 'repoB', {
      hostId: 'runtime:env-1',
      runtimeOwnerEnvironmentId: 'env-1',
      instanceId: 'srv-1'
    })
    const rows = [localW, sshW, pairedChild]
    const [idLocal, idSsh, idPaired] = [
      wsId(sharedKey, 'local'),
      wsId(sharedKey, 'ssh:build-box'),
      wsId(pairedChild.id, 'runtime:env-1')
    ]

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
    const roots = resolveWorkspaceMembershipRoots({ rows, crossStoreLineage })

    // F3: workspace claims with identical workspaceKey on two hosts stay distinct and never steal each other.
    const wsLocal = assignWindowClaim([], 'win-ws-local', wsClaim(sharedKey, 'loc-1', 'local'))
    const wsBothHosts = assignWindowClaim(
      wsLocal.windows,
      'win-ws-ssh',
      wsClaim(sharedKey, 'ssh-1', 'ssh:build-box')
    )
    expect(wsBothHosts.windowsToClose).toEqual([])
    checkState(wsBothHosts.windows, rows, EMPTY_ROOTS, {
      [idLocal]: 'win-ws-local',
      [idSsh]: 'win-ws-ssh'
    })

    const sshProj = assignWindowClaim([], 'win-ssh-orca', projClaim('orca', 'ssh:build-box'))
    checkState(sshProj.windows, rows, roots, {
      [idSsh]: 'win-ssh-orca',
      [idLocal]: 'main',
      [idPaired]: 'main'
    })

    const bothProj = assignWindowClaim(
      sshProj.windows,
      'win-local-orca',
      projClaim('orca', 'local')
    )
    checkState(bothProj.windows, rows, roots, {
      [idLocal]: 'win-local-orca',
      [idPaired]: 'win-local-orca',
      [idSsh]: 'win-ssh-orca'
    })
  })

  it('11. W16: archiving drops workspace claim and removes project membership', () => {
    const rows = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1', isArchived: true }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2', isArchived: true }),
      wt('repoA::/a3', 'repoA', { instanceId: 'i3', isArchived: false })
    ]
    const [id1, id2, id3] = rows.map((r) => wsId(r.id))
    const roots = resolveWorkspaceMembershipRoots({ rows })

    let claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-ws-a1', wsClaim(rows[0].id, 'i1')).windows
    expectOwners(desiredOwners(claims, rows, roots), {
      [id1]: 'main',
      [id2]: 'main',
      [id3]: 'win-proj-a'
    })

    const pruned = pruneStaleClaimsForRows(claims, rows)
    expect(pruned.windowsToClose).toEqual(['win-ws-a1'])
    expect(pruned.windows.map((w) => w.windowKey)).toEqual(['win-proj-a'])
    checkState(pruned.windows, rows, roots, { [id1]: 'main', [id2]: 'main', [id3]: 'win-proj-a' })

    const unarchivedRows = rows.map((row) => ({ ...row, isArchived: false }))
    checkState(pruned.windows, unarchivedRows, roots, { [id1]: 'win-proj-a', [id2]: 'win-proj-a' })
  })

  it('12. W20: same path with new instance id fails desiredOwners rule 1, drops claim, and places by membership', () => {
    const recreated = wt('repoA::/a1', 'repoA', { instanceId: 'inst-2' })
    const noInstanceRow = wt('repoA::/legacy', 'repoA')
    const rows = [recreated, noInstanceRow]
    const roots = resolveWorkspaceMembershipRoots({ rows })
    const [idRecreated, idLegacy] = [wsId(recreated.id), wsId(noInstanceRow.id)]

    let claims = assignWindowClaim([], 'win-ws-old', wsClaim(recreated.id, 'inst-1')).windows
    claims = assignWindowClaim(
      claims,
      'win-ws-legacy',
      wsClaim(noInstanceRow.id, 'inst-old')
    ).windows

    // F2: before pruning, desiredOwners rule 1 rejects the mismatched instanceId directly.
    expectOwners(desiredOwners(claims, rows, roots), {
      [idRecreated]: 'main',
      [idLegacy]: 'win-ws-legacy'
    })

    const prunedMain = pruneStaleClaimsForRows(claims, rows)
    expect(prunedMain.windowsToClose).toEqual(['win-ws-old'])
    checkState(prunedMain.windows, rows, roots, {
      [idRecreated]: 'main',
      [idLegacy]: 'win-ws-legacy'
    })

    const withProjA = assignWindowClaim(claims, 'win-proj-a', projClaim('repoA')).windows
    expect(ownerOf(desiredOwners(withProjA, rows, roots), idRecreated)).toBe('win-proj-a')
    const prunedWithProj = pruneStaleClaimsForRows(withProjA, rows)
    expect(prunedWithProj.windowsToClose).toEqual(['win-ws-old'])
    checkState(prunedWithProj.windows, rows, roots, {
      [idRecreated]: 'win-proj-a',
      [idLegacy]: 'win-ws-legacy'
    })
  })

  it('12b. keeps prior project-owned workspaces omitted by a transient catalog refresh', () => {
    const rows = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' })
    ]
    const roots = resolveWorkspaceMembershipRoots({ rows })
    const claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    const [id1, id2] = rows.map((r) => wsId(r.id))
    const applied = desiredOwners(claims, rows, roots)
    expectOwners(applied, { [id1]: 'win-proj-a', [id2]: 'win-proj-a' })

    expectOwners(desiredOwners(claims, [], roots, applied), {
      [id1]: 'win-proj-a',
      [id2]: 'win-proj-a'
    })
    expectOwners(desiredOwners(claims, [rows[0]], roots, applied), {
      [id1]: 'win-proj-a',
      [id2]: 'win-proj-a'
    })
    // An archived row is still present in the listing, so it must lose project ownership.
    expectOwners(
      desiredOwners(claims, [{ ...rows[0], isArchived: true }, rows[1]], roots, applied),
      { [id1]: 'main', [id2]: 'win-proj-a' }
    )
    // A confirmed-gone workspace is not retained when the listing omits its row.
    expectOwners(desiredOwners(claims, [], roots, applied, new Set([id1])), {
      [id2]: 'win-proj-a'
    })
    expect(desiredOwners(claims, [], roots).size).toBe(0)
  })

  it('13. N8/W18: repo removed drops project and nested workspace claims on that host only', () => {
    const [a1, a2, b1] = [
      wt('repoA::/a1', 'repoA', { instanceId: 'i1' }),
      wt('repoA::/a2', 'repoA', { instanceId: 'i2' }),
      wt('repoB::/b1', 'repoB', { instanceId: 'b1' })
    ]
    const sshA1 = wt('repoA::/a1', 'repoA', { hostId: 'ssh:box', instanceId: 'sa1' })
    const sshA2 = wt('repoA::/a2', 'repoA', { hostId: 'ssh:box', instanceId: 'sa2' })

    let claims = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    claims = assignWindowClaim(claims, 'win-ws-a1', wsClaim(a1.id, 'i1')).windows
    claims = assignWindowClaim(claims, 'win-ws-a2', wsClaim(a2.id, 'i2')).windows
    claims = assignWindowClaim(claims, 'win-ws-b1', wsClaim(b1.id, 'b1')).windows
    claims = assignWindowClaim(claims, 'win-ssh-proj-a', projClaim('repoA', 'ssh:box')).windows
    // F3: SSH workspace claim with the same repoId and workspaceKey survives local repo removal.
    claims = assignWindowClaim(claims, 'win-ssh-ws-a1', wsClaim(sshA1.id, 'sa1', 'ssh:box')).windows

    const afterRemove = dropClaimsForItemGone(claims, {
      kind: 'project',
      hostId: 'local',
      repoId: 'repoA'
    })
    expect(afterRemove.windowsToClose).toEqual(['win-proj-a', 'win-ws-a1', 'win-ws-a2'])
    expect(afterRemove.windows.map((w) => w.windowKey)).toEqual([
      'win-ws-b1',
      'win-ssh-proj-a',
      'win-ssh-ws-a1'
    ])

    const remainingRows = [b1, sshA1, sshA2]
    checkState(
      afterRemove.windows,
      remainingRows,
      resolveWorkspaceMembershipRoots({ rows: remainingRows }),
      {
        [wsId(b1.id)]: 'win-ws-b1',
        [wsId(sshA1.id, 'ssh:box')]: 'win-ssh-ws-a1',
        [wsId(sshA2.id, 'ssh:box')]: 'win-ssh-proj-a'
      }
    )

    const afterSingleWs = dropClaimsForItemGone(claims, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: a1.id
    })
    expect(afterSingleWs.windowsToClose).toEqual(['win-ws-a1'])
    expect(afterSingleWs.windows.some((w) => w.windowKey === 'win-proj-a')).toBe(true)
  })

  it('14. N7: restore pruning runs parents first, drops dangling/archived/group/bad-version/mismatched records', () => {
    const catalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set([projectIdentityOf('local', 'repoA')]),
      existingFolderWorkspaces: new Set([wsId(folderWorkspaceKey('f-live'))]),
      knownInstanceIdByWorkspace: new Map([[wsId('repoA::/stale'), 'inst-new']]),
      archivedWorkspaces: new Set([wsId('repoA::/archived')])
    }
    const records: PersistedOwnershipWindowRecord[] = [
      persisted('win-child-ok', 'workspace', [wsClaim('repoA::/a1', 'i1')], {
        parentWindowKey: 'win-proj-ok'
      }),
      persisted('win-child-orphan', 'workspace', [wsClaim('repoA::/a2')], {
        parentWindowKey: 'win-bad-version'
      }),
      persisted('win-proj-ok', 'project', [
        projClaim('repoA'),
        wsClaim(FLOATING_TERMINAL_WORKTREE_ID)
      ]),
      persisted('win-dead-primary', 'project', [
        projClaim('repoGone'),
        wsClaim(FLOATING_TERMINAL_WORKTREE_ID)
      ]),
      persisted('win-kind-mismatch', 'workspace', [projClaim('repoA')]),
      persisted('win-archived', 'workspace', [wsClaim('repoA::/archived')]),
      persisted('win-ssh-float', 'workspace', [
        wsClaim(FLOATING_TERMINAL_WORKTREE_ID, undefined, 'ssh:box')
      ]),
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
      'win-folder-live'
    ])
    // W11: secondary floating-terminal claim is stripped on restore while the primary project window survives.
    expect(result.restorable.find((r) => r.windowKey === 'win-proj-ok')?.payload.claims).toEqual([
      projClaim('repoA')
    ])
    expect(result.restorable.find((r) => r.windowKey === 'win-child-ok')?.parentWindowKey).toBe(
      'win-proj-ok'
    )
    expect(
      result.restorable.find((r) => r.windowKey === 'win-child-orphan')?.parentWindowKey
    ).toBeUndefined()
    expect(result.prunedWindowKeys).toEqual(
      expect.arrayContaining([
        'win-dead-primary',
        'win-kind-mismatch',
        'win-archived',
        'win-ssh-float',
        'win-folder-gone',
        'win-float',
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
    checkState(
      result.windowClaims,
      knownRows,
      resolveWorkspaceMembershipRoots({ rows: knownRows }),
      {
        [wsId('repoA::/a1')]: 'win-child-ok',
        [wsId('repoA::/a2')]: 'win-child-orphan'
      }
    )
  })

  it('15. claiming or dropping items across multi-claim windows enforces exclusivity and primary lifetime', () => {
    const a1 = wt('repoA::/a1', 'repoA', { instanceId: 'i1' })
    const floating = wt(FLOATING_TERMINAL_WORKTREE_ID, '')
    const rows = [a1, floating]
    const [idA1, idFloat] = [wsId(a1.id), wsId(FLOATING_TERMINAL_WORKTREE_ID)]

    let state = assignWindowClaim([], 'win-1', wsClaim(a1.id, 'i1')).windows
    state = assignWindowClaim(state, 'win-1', wsClaim(FLOATING_TERMINAL_WORKTREE_ID)).windows

    // F5: releasing only a secondary claim keeps win-1 open; dropping or stealing the primary closes win-1.
    const releasedSec = releaseWindowClaims(state, 'win-1', wsClaim(FLOATING_TERMINAL_WORKTREE_ID))
    expect(releasedSec.windowsToClose).toEqual([])
    expect(releasedSec.windows).toEqual([{ windowKey: 'win-1', claims: [wsClaim(a1.id, 'i1')] }])

    const gonePrimary = dropClaimsForItemGone(state, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: a1.id
    })
    expect(gonePrimary.windowsToClose).toEqual(['win-1'])
    expect(gonePrimary.windows).toEqual([])

    const stolenPrimary = assignWindowClaim(state, 'win-3', wsClaim(a1.id, 'i1'))
    expect(stolenPrimary.windowsToClose).toEqual(['win-1'])
    checkState(stolenPrimary.windows, rows, EMPTY_ROOTS, { [idA1]: 'win-3', [idFloat]: 'main' })

    const movedSec = assignWindowClaim(state, 'win-2', wsClaim(FLOATING_TERMINAL_WORKTREE_ID))
    expect(movedSec.windowsToClose).toEqual([])
    const movedPrimary = assignWindowClaim(movedSec.windows, 'win-3', wsClaim(a1.id, 'i1'))
    expect(movedPrimary.windowsToClose).toEqual(['win-1'])
    checkState(movedPrimary.windows, rows, EMPTY_ROOTS, { [idA1]: 'win-3', [idFloat]: 'win-2' })

    expect(assignWindowClaim(movedPrimary.windows, 'main', wsClaim(a1.id)).windows).toBe(
      movedPrimary.windows
    )
    expect(
      desiredOwners([{ windowKey: MAIN_WINDOW_KEY, claims: [wsClaim(a1.id)] }], rows, EMPTY_ROOTS)
        .size
    ).toBe(0)
    // S3: a group claim never joins a project or workspace window.
    expect(
      assignWindowClaim(movedPrimary.windows, 'win-3', {
        kind: 'group',
        hostId: 'local',
        workspaceKey: a1.id,
        groupId: 'g1'
      }).windows
    ).toBe(movedPrimary.windows)
  })

  it('16. payload codec round trip is identity and malformed or mixed group inputs are unrestorable', () => {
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

    const groupClaim = { kind: 'group', hostId: 'local', workspaceKey: 'repoA::/a1', groupId: 'g1' }
    expect(parseWindowClaim(groupClaim)).toEqual(groupClaim)

    const bad = (claims: unknown, view: unknown = EMPTY_VIEW, v: unknown = 1) => ({
      v,
      claims,
      view
    })
    const invalidInputs: unknown[] = [
      null,
      undefined,
      'not-an-object',
      [],
      bad(projectPayload.claims, projectPayload.view, 2),
      bad(projectPayload.claims, projectPayload.view, '1'),
      bad([], projectPayload.view),
      bad([groupClaim, wsClaim('repoA::/a1')], projectPayload.view),
      bad([projClaim('repoA'), projClaim('repoA')]),
      bad([{ kind: 'project', hostId: 'bogus-host', repoId: 'repoA' }]),
      bad([{ kind: 'project', hostId: 'runtime:unresolved-owner', repoId: 'repoA' }]),
      bad([{ kind: 'project', hostId: 'local', repoId: folderWorkspaceRepoId('g1') }]),
      bad([{ kind: 'workspace', hostId: 'local', workspaceKey: 'repoA::/a1', instanceId: '' }]),
      bad(projectPayload.claims, {
        activeWorkspace: { hostId: ' local ', workspaceKey: 'repoA::/a1' },
        activeRepoId: null
      }),
      bad(projectPayload.claims, { activeWorkspace: null, activeRepoId: '' })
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
    checkState(decodedClaims, rows, resolveWorkspaceMembershipRoots({ rows }), {
      [wsId('repoA::/work', 'ssh:build-box')]: 'win-proj',
      [wsId('repoA::/a1')]: 'win-ws',
      [wsId(FLOATING_TERMINAL_WORKTREE_ID)]: 'win-ws'
    })
  })

  it('lineage-rooted workspace claims carry child and cross-repo descendants and nest child claims', () => {
    const parent = wt('repoA::/parent', 'repoA', { instanceId: 'inst-p' })
    const childA = wt('repoA::/child-a', 'repoA', { instanceId: 'inst-ca' })
    const childB = wt('repoB::/child-b', 'repoB', { instanceId: 'inst-cb' })
    const grand = wt('repoB::/grand', 'repoB', { instanceId: 'inst-g' })
    const rows = [parent, childA, childB, grand]
    const lineageById = {
      [childA.id]: lineageEdge(childA, parent),
      [childB.id]: lineageEdge(childB, parent),
      [grand.id]: lineageEdge(grand, childB)
    }

    const parentOut = assignWindowClaim([], 'win-parent', wsClaim(parent.id, 'inst-p'))
    const roots1 = resolveWindowClaimMembershipRoots({ rows, lineageById }, parentOut.windows)
    checkState(parentOut.windows, rows, roots1, {
      [wsId(parent.id)]: 'win-parent',
      [wsId(childA.id)]: 'win-parent',
      [wsId(childB.id)]: 'win-parent',
      [wsId(grand.id)]: 'win-parent'
    })

    const childOut = assignWindowClaim(
      parentOut.windows,
      'win-child',
      wsClaim(childB.id, 'inst-cb')
    )
    const roots2 = resolveWindowClaimMembershipRoots({ rows, lineageById }, childOut.windows)
    checkState(childOut.windows, rows, roots2, {
      [wsId(parent.id)]: 'win-parent',
      [wsId(childA.id)]: 'win-parent',
      [wsId(childB.id)]: 'win-child',
      [wsId(grand.id)]: 'win-child'
    })
    expect(
      parentWindowKeyOfClaim(wsClaim(childB.id, 'inst-cb'), childOut.windows, roots2, 'win-child')
    ).toBe('win-parent')

    const recreatedRows = [{ ...parent, instanceId: 'inst-new' }, childA, childB, grand]
    const staleRoots = resolveWindowClaimMembershipRoots(
      { rows: recreatedRows, lineageById },
      parentOut.windows
    )
    checkState(parentOut.windows, recreatedRows, staleRoots, {
      [wsId(parent.id)]: 'main',
      [wsId(childA.id)]: 'main',
      [wsId(childB.id)]: 'main',
      [wsId(grand.id)]: 'main'
    })
  })
})

import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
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
import type { FolderLineageRecordOf } from '../worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../worktree/types'
import { parseBotOpenRequest, parseBotOpenTarget } from './bot-open-request'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  isNonProjectWorkspaceRow,
  resolveWorkspaceMembershipRoots,
  type WorkspaceMembershipRoots
} from './project-membership-roots'
import {
  assignWindowClaim,
  dropAllBotClaims,
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims
} from './window-claim-mutations'
import {
  isWindowClaimRestorable,
  pruneRestoredWindowClaims,
  type RestoreCatalogSnapshot
} from './window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  claimedBotHomesOf,
  cloneWindowClaim,
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  hasBotClaim,
  hasMembershipClaim,
  isBotWindowClaims,
  isTabWindowClaims,
  parseWindowClaim,
  projectIdentityOf,
  workspaceIdentityOf,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type GroupWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import {
  desiredGroupOwners,
  ownerOfGroup,
  workspaceShareOf,
  type LayoutGroupsByWorkspace,
  type OwnershipLevels
} from './window-group-claims'
import {
  desiredOwners,
  diffWorkspaceOwners,
  ownerOf,
  parentWindowKeyOfClaim
} from './window-owner-resolution'
import {
  EMPTY_VIEW,
  applyDiff,
  expectOwners,
  folderRow,
  lineageEdge,
  persisted,
  projClaim,
  wsClaim,
  wsId,
  wt
} from './window-ownership.test-fixture'

const HOST = LOCAL_EXECUTION_HOST_ID
const botClaim = (
  homeFolderId: string,
  botId = `bot-${homeFolderId}`,
  hostId: ExecutionHostId = HOST
): BotWindowClaim => ({
  kind: 'bot',
  hostId,
  homeWorkspaceKey: folderWorkspaceKey(homeFolderId),
  botId
})

const groupClaim = (
  workspaceKey: string,
  groupId: string,
  hostId: ExecutionHostId = HOST
): GroupWindowClaim => ({
  kind: 'group',
  hostId,
  workspaceKey,
  groupId
})

function folderParentsOf(
  entries: readonly (readonly [Worktree, string])[]
): FolderLineageRecordOf<Worktree> {
  const byId = new Map<string, WorkspaceLineageEdge>(
    entries.map(([child, homeFolderId]) => [
      child.id,
      {
        parentWorkspaceKey: folderWorkspaceKey(homeFolderId),
        parentInstanceId: homeFolderId,
        childInstanceId: child.instanceId ?? null
      }
    ])
  )
  return (row) => byId.get(row.id)
}

/** Assert K1 (one owner per bot), K2 (whole bot set, never a project window), and K3 (stage 1 & 2 invariants). */
function assertBotInvariants(params: {
  readonly windows: readonly WindowClaims[]
  readonly rows: readonly Worktree[]
  readonly roots: WorkspaceMembershipRoots
  readonly desired: ReadonlyMap<WorkspaceIdentity, string>
  readonly layoutGroups?: LayoutGroupsByWorkspace
}): void {
  const { windows, rows, roots, desired, layoutGroups } = params
  const windowKeys = new Set<string>()
  const claimedItems = new Set<ClaimItemIdentity>()
  const claimsByWindow = new Map<string, WindowClaims>()
  const botWindowByHome = new Map<WorkspaceIdentity, string>()
  const projectWindowKeys = new Set<string>()

  for (const entry of windows) {
    expect(entry.windowKey).not.toBe('')
    expect(entry.windowKey).not.toBe(MAIN_WINDOW_KEY)
    expect(windowKeys.has(entry.windowKey)).toBe(false)
    windowKeys.add(entry.windowKey)
    expect(entry.claims.length).toBeGreaterThanOrEqual(1)
    claimsByWindow.set(entry.windowKey, entry)

    if (entry.claims.some((claim) => claim.kind === 'bot')) {
      expect(isBotWindowClaims(entry.claims)).toBe(true)
    }
    if (entry.claims.some((claim) => claim.kind === 'group')) {
      expect(isTabWindowClaims(entry.claims)).toBe(true)
    }
    if (entry.claims[0].kind === 'project') {
      projectWindowKeys.add(entry.windowKey)
    }

    for (const claim of entry.claims) {
      const itemId = claimItemIdentity(claim)
      expect(claimedItems.has(itemId)).toBe(false)
      claimedItems.add(itemId)
      if (claim.kind === 'bot') {
        const homeId = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
        // K1: at most one bot claim per home.
        expect(botWindowByHome.has(homeId)).toBe(false)
        botWindowByHome.set(homeId, entry.windowKey)
      }
    }
  }

  for (const [ws, owner] of desired) {
    expect(owner).not.toBe(MAIN_WINDOW_KEY)
    expect(claimsByWindow.has(owner)).toBe(true)
    expect(ownerOf(desired, ws)).toBe(owner)
  }

  for (const row of rows) {
    const identity = wsId(row.id, row.hostId ?? HOST)
    const owner = ownerOf(desired, identity)
    expect(owner.length).toBeGreaterThan(0)
    const botHome = botWindowByHome.has(identity) ? identity : roots.botHomeByIdentity.get(identity)
    const rootProject = roots.projectByIdentity.get(identity) ?? null

    const hasDirectWorkspaceClaim = windows.some((entry) =>
      entry.claims.some(
        (claim) =>
          claim.kind === 'workspace' &&
          wsId(claim.workspaceKey, claim.hostId) === identity &&
          (claim.instanceId === undefined ||
            row.instanceId === undefined ||
            claim.instanceId === row.instanceId)
      )
    )

    if (!row.isArchived && botHome !== undefined && !hasDirectWorkspaceClaim) {
      // K2: every non-archived bot member resolves to its bot window, never a project window.
      const expectedBotWin = botWindowByHome.get(botHome)
      expect(owner).toBe(expectedBotWin)
      expect(projectWindowKeys.has(owner)).toBe(false)
    }

    const claimCovers = (claim: WindowClaim): boolean => {
      if (claim.kind === 'workspace') {
        return (
          wsId(claim.workspaceKey, claim.hostId) === identity &&
          (claim.instanceId === undefined ||
            row.instanceId === undefined ||
            claim.instanceId === row.instanceId)
        )
      }
      if (claim.kind === 'bot') {
        const homeId = wsId(claim.homeWorkspaceKey, claim.hostId)
        return botHome === homeId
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
      for (const entry of windows) {
        expect(entry.claims.some(claimCovers)).toBe(false)
      }
    }
  }

  if (layoutGroups) {
    // K3 (J1–J3): every tab/group of every layout belongs to exactly one window with no loss or duplication.
    const groups = desiredGroupOwners(windows, layoutGroups)
    const levels: OwnershipLevels = { workspaces: desired, groups }
    const allWindowKeys = [MAIN_WINDOW_KEY, ...windowKeys]

    for (const [workspace, groupTabMap] of layoutGroups) {
      const groupIds = [...groupTabMap.keys()]
      const allTabs = [...groupTabMap.values()].flat()
      const seenTabs: string[] = []
      for (const windowKey of allWindowKeys) {
        const share = workspaceShareOf(levels, windowKey, workspace, groupIds)
        const drawnGroups =
          share.kind === 'all' ? groupIds : share.kind === 'groups' ? [...share.groupIds] : []
        for (const groupId of drawnGroups) {
          expect(ownerOfGroup(levels, workspace, groupId)).toBe(windowKey)
          seenTabs.push(...(groupTabMap.get(groupId) ?? []))
        }
      }
      expect(seenTabs.sort()).toEqual([...allTabs].sort())
    }
  }
}

function resolveAndCheck(params: {
  readonly windows: readonly WindowClaims[]
  readonly rows: readonly Worktree[]
  readonly lineageById?: Readonly<Record<string, WorktreeLineage>>
  readonly folderRecordOf?: FolderLineageRecordOf<Worktree>
  readonly crossStoreLineage?: CrossStoreLineageView
  readonly expected: Readonly<Record<string, string>>
  readonly layoutGroups?: LayoutGroupsByWorkspace
}) {
  const { windows, rows, expected, layoutGroups, ...lineage } = params
  const roots = hasMembershipClaim(windows)
    ? resolveWorkspaceMembershipRoots({ rows, ...lineage }, claimedBotHomesOf(windows))
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const desired = desiredOwners(windows, rows, roots)
  expectOwners(desired, expected)
  assertBotInvariants({ windows, rows, roots, desired, layoutGroups })
  return { roots, desired }
}

describe('window-bot-claims pure model (B1)', () => {
  it('1. pop out a bot with three workers -> all four resolve to bot window; move back -> all four to main', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const w2 = wt('repoB::/w2', 'repoB', { instanceId: 'i2' })
    const w3 = wt('repoA::/w3', 'repoA', { instanceId: 'i3' })
    const unrelated = wt('repoA::/other', 'repoA', { instanceId: 'io' })
    const rows = [home, w1, w2, w3, unrelated]
    const folderRecordOf = folderParentsOf([
      [w1, 'bot-home-1'],
      [w2, 'bot-home-1'],
      [w3, 'bot-home-1']
    ])
    const [idHome, id1, id2, id3, idOther] = rows.map((row) => wsId(row.id))
    const empty = new Map<WorkspaceIdentity, string>()

    const popped = assignWindowClaim([], 'win-bot-2', botClaim('bot-home-1', 'layout-owner'))
    expect(hasBotClaim(popped.windows)).toBe(true)
    expect(hasMembershipClaim(popped.windows)).toBe(true)
    const { desired: desiredPopped } = resolveAndCheck({
      windows: popped.windows,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'win-bot-2',
        [id1]: 'win-bot-2',
        [id2]: 'win-bot-2',
        [id3]: 'win-bot-2',
        [idOther]: 'main'
      }
    })
    expect(diffWorkspaceOwners(empty, desiredPopped).batches).toEqual([
      { fromWindowKey: 'main', toWindowKey: 'win-bot-2', workspaces: [idHome, id1, id2, id3] }
    ])
    expect(applyDiff(empty, desiredPopped)).toEqual(desiredPopped)

    const returned = releaseWindowClaims(popped.windows, 'win-bot-2')
    expect(returned.windows).toEqual([])
    expect(returned.windowsToClose).toEqual(['win-bot-2'])
    const { desired: desiredReturned } = resolveAndCheck({
      windows: returned.windows,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'main',
        [id1]: 'main',
        [id2]: 'main',
        [id3]: 'main',
        [idOther]: 'main'
      }
    })
    expect(diffWorkspaceOwners(desiredPopped, desiredReturned).batches).toEqual([
      { fromWindowKey: 'win-bot-2', toWindowKey: 'main', workspaces: [idHome, id1, id2, id3] }
    ])
    expect(applyDiff(desiredPopped, desiredReturned)).toEqual(desiredReturned)
  })

  it('2. worker in a popped-out project resolves to bot window when bot is out, else main, never project window', () => {
    const home = { ...folderRow('bot-home-1'), instanceId: 'bot-home-1' }
    const workerInP = wt('repoP::/worker', 'repoP', { instanceId: 'iw' })
    const normalInP = wt('repoP::/normal', 'repoP', { instanceId: 'in' })
    const rows = [home, workerInP, normalInP]
    const folderRecordOf = folderParentsOf([[workerInP, 'bot-home-1']])
    const [idHome, idWorker, idNormal] = rows.map((row) => wsId(row.id))

    const projOnly = assignWindowClaim([], 'win-proj-p', projClaim('repoP')).windows
    resolveAndCheck({
      windows: projOnly,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'main',
        [idWorker]: 'main',
        [idNormal]: 'win-proj-p'
      }
    })

    const withBot = assignWindowClaim(projOnly, 'win-bot-2', botClaim('bot-home-1')).windows
    resolveAndCheck({
      windows: withBot,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'win-bot-2',
        [idWorker]: 'win-bot-2',
        [idNormal]: 'win-proj-p'
      }
    })

    // Guard: even if the bot home itself is re-parented under a worktree in repoP, bot wins over project.
    const reparentedLineage: Record<string, WorktreeLineage> = {
      [home.id]: lineageEdge(home, normalInP)
    }
    resolveAndCheck({
      windows: withBot,
      rows,
      lineageById: reparentedLineage,
      folderRecordOf,
      expected: {
        [idHome]: 'win-bot-2',
        [idWorker]: 'win-bot-2',
        [idNormal]: 'win-proj-p'
      }
    })
  })

  it('3. worker with its own workspace claim stays in its window when bot pops out and closes (N1-N3)', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const w2 = wt('repoA::/w2', 'repoA', { instanceId: 'i2' })
    const rows = [home, w1, w2]
    const folderRecordOf = folderParentsOf([
      [w1, 'bot-home-1'],
      [w2, 'bot-home-1']
    ])
    const [idHome, id1, id2] = rows.map((row) => wsId(row.id))

    const wsOnly = assignWindowClaim([], 'win-ws-1', wsClaim(w1.id, 'i1')).windows
    resolveAndCheck({
      windows: wsOnly,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'main',
        [id1]: 'win-ws-1',
        [id2]: 'main'
      }
    })

    const withBot = assignWindowClaim(wsOnly, 'win-bot-2', botClaim('bot-home-1')).windows
    const { roots } = resolveAndCheck({
      windows: withBot,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'win-bot-2',
        [id1]: 'win-ws-1',
        [id2]: 'win-bot-2'
      }
    })
    expect(parentWindowKeyOfClaim(wsClaim(w1.id, 'i1'), withBot, roots, 'win-ws-1')).toBe(
      'win-bot-2'
    )

    const botClosed = releaseWindowClaims(withBot, 'win-bot-2')
    expect(botClosed.windowsToClose).toEqual(['win-bot-2'])
    const { roots: rootsAfter } = resolveAndCheck({
      windows: botClosed.windows,
      rows,
      folderRecordOf,
      expected: {
        [idHome]: 'main',
        [id1]: 'win-ws-1',
        [id2]: 'main'
      }
    })
    expect(
      parentWindowKeyOfClaim(wsClaim(w1.id, 'i1'), botClosed.windows, rootsAfter, 'win-ws-1')
    ).toBeUndefined()
  })

  it('4. new worker row under home resolves to bot window, and a child or cross-store worker too', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const w1Child = wt('repoB::/w1-child', 'repoB', { instanceId: 'ic' })
    const remoteWorker = wt('repoC::/remote-w', 'repoC', {
      hostId: 'runtime:env-1',
      runtimeOwnerEnvironmentId: 'env-1',
      instanceId: 'rw'
    })
    const [idHome, id1, idChild, idRemote] = [
      wsId(home.id),
      wsId(w1.id),
      wsId(w1Child.id),
      wsId(remoteWorker.id, 'runtime:env-1')
    ]
    const windows = assignWindowClaim([], 'win-bot-2', botClaim('bot-home-1')).windows

    resolveAndCheck({
      windows,
      rows: [home],
      expected: { [idHome]: 'win-bot-2' }
    })

    resolveAndCheck({
      windows,
      rows: [home, w1],
      folderRecordOf: folderParentsOf([[w1, 'bot-home-1']]),
      expected: { [idHome]: 'win-bot-2', [id1]: 'win-bot-2' }
    })

    const crossStoreRecord: CrossStoreWorkspaceLineage = {
      childWorkspaceKey: worktreeWorkspaceKey(remoteWorker.id),
      childInstanceId: 'rw',
      parent: {
        installationId: 'install-local',
        workspaceKey: folderWorkspaceKey('bot-home-1'),
        instanceId: 'bot-home-1'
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

    resolveAndCheck({
      windows,
      rows: [home, w1, w1Child, remoteWorker],
      folderRecordOf: folderParentsOf([[w1, 'bot-home-1']]),
      lineageById: { [w1Child.id]: lineageEdge(w1Child, w1) },
      crossStoreLineage,
      expected: {
        [idHome]: 'win-bot-2',
        [id1]: 'win-bot-2',
        [idChild]: 'win-bot-2',
        [idRemote]: 'win-bot-2'
      }
    })
  })

  it('5. re-parenting a workspace under the home and out of it updates membership', () => {
    const home = folderRow('bot-home-1')
    const ws = wt('repoA::/ws', 'repoA', { instanceId: 'iw' })
    const projRoot = wt('repoA::/root', 'repoA', { instanceId: 'ir' })
    const rows = [home, ws, projRoot]
    const [idHome, idWs, idRoot] = rows.map((row) => wsId(row.id))

    let windows = assignWindowClaim([], 'win-bot-2', botClaim('bot-home-1')).windows
    windows = assignWindowClaim(windows, 'win-proj-a', projClaim('repoA')).windows

    const { desired: beforeHandover } = resolveAndCheck({
      windows,
      rows,
      expected: {
        [idHome]: 'win-bot-2',
        [idWs]: 'win-proj-a',
        [idRoot]: 'win-proj-a'
      }
    })

    // Hand workspace to the bot (re-parent under home).
    const { desired: underBot } = resolveAndCheck({
      windows,
      rows,
      folderRecordOf: folderParentsOf([[ws, 'bot-home-1']]),
      expected: {
        [idHome]: 'win-bot-2',
        [idWs]: 'win-bot-2',
        [idRoot]: 'win-proj-a'
      }
    })
    expect(diffWorkspaceOwners(beforeHandover, underBot).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'win-bot-2', workspaces: [idWs] }
    ])

    // Re-parent workspace back out under repoA root.
    const { desired: backOut } = resolveAndCheck({
      windows,
      rows,
      lineageById: { [ws.id]: lineageEdge(ws, projRoot) },
      expected: {
        [idHome]: 'win-bot-2',
        [idWs]: 'win-proj-a',
        [idRoot]: 'win-proj-a'
      }
    })
    expect(diffWorkspaceOwners(underBot, backOut).batches).toEqual([
      { fromWindowKey: 'win-bot-2', toWindowKey: 'win-proj-a', workspaces: [idWs] }
    ])
  })

  it('6. bot deleted, home folder gone, or bots turned off drops claim, closes window, workers return to main', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const rows = [home, w1]
    const folderRecordOf = folderParentsOf([[w1, 'bot-home-1']])
    const [idHome, id1] = rows.map((row) => wsId(row.id))

    const windows = assignWindowClaim([], 'win-bot-2', botClaim('bot-home-1')).windows

    const byBotGone = dropClaimsForItemGone(windows, {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: home.id
    })
    expect(byBotGone.windows).toEqual([])
    expect(byBotGone.windowsToClose).toEqual(['win-bot-2'])
    resolveAndCheck({
      windows: byBotGone.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'main', [id1]: 'main' }
    })

    const byFolderGone = dropClaimsForItemGone(windows, {
      kind: 'workspace',
      hostId: HOST,
      workspaceKey: home.id
    })
    expect(byFolderGone.windows).toEqual([])
    expect(byFolderGone.windowsToClose).toEqual(['win-bot-2'])
    resolveAndCheck({
      windows: byFolderGone.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'main', [id1]: 'main' }
    })

    // Repo removal never drops a bot claim.
    const byProjectGone = dropClaimsForItemGone(windows, {
      kind: 'project',
      hostId: HOST,
      repoId: 'repoA'
    })
    expect(byProjectGone.windowsToClose).toEqual([])
    expect(byProjectGone.windows).toEqual(windows)

    // Bots turned off drops all bot claims in one mutation while keeping non-bot windows.
    let mixed = assignWindowClaim(windows, 'win-bot-3', botClaim('bot-home-2')).windows
    mixed = assignWindowClaim(mixed, 'win-proj-a', projClaim('repoA')).windows
    const botsOff = dropAllBotClaims(mixed)
    expect(botsOff.windowsToClose).toEqual(['win-bot-2', 'win-bot-3'])
    expect(botsOff.windows).toEqual([{ windowKey: 'win-proj-a', claims: [projClaim('repoA')] }])

    // Archived home row is pruned by row reconciliation.
    const pruned = pruneStaleClaimsForRows(windows, [
      { id: home.id, hostId: HOST, isArchived: true }
    ])
    expect(pruned.windowsToClose).toEqual(['win-bot-2'])
    expect(pruned.windows).toEqual([])
  })

  it('7. second claim on the same home from another window moves it exclusively and closes the first', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const rows = [home, w1]
    const folderRecordOf = folderParentsOf([[w1, 'bot-home-1']])
    const [idHome, id1] = rows.map((row) => wsId(row.id))

    const first = assignWindowClaim([], 'win-bot-2', botClaim('bot-home-1', 'bot-a'))
    const { desired: firstDesired } = resolveAndCheck({
      windows: first.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'win-bot-2', [id1]: 'win-bot-2' }
    })

    // Same home identity with even a different botId string still collides by home identity (B3/K1).
    const moved = assignWindowClaim(first.windows, 'win-bot-3', botClaim('bot-home-1', 'bot-b'))
    expect(moved.windowsToClose).toEqual(['win-bot-2'])
    expect([...moved.affectedWindowKeys].sort()).toEqual(['win-bot-2', 'win-bot-3'])
    const { desired: movedDesired } = resolveAndCheck({
      windows: moved.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'win-bot-3', [id1]: 'win-bot-3' }
    })
    expect(diffWorkspaceOwners(firstDesired, movedDesired).batches).toEqual([
      { fromWindowKey: 'win-bot-2', toWindowKey: 'win-bot-3', workspaces: [idHome, id1] }
    ])

    // B4 / admitsClaim: one bot per window, no mixing with project/workspace/group, floating terminal allowed (W11).
    const secondBotSameWin = assignWindowClaim(moved.windows, 'win-bot-3', botClaim('bot-home-2'))
    expect(secondBotSameWin.windows).toBe(moved.windows)
    const projOnBotWin = assignWindowClaim(moved.windows, 'win-bot-3', projClaim('repoA'))
    expect(projOnBotWin.windows).toBe(moved.windows)
    const wsOnBotWin = assignWindowClaim(moved.windows, 'win-bot-3', wsClaim(w1.id, 'i1'))
    expect(wsOnBotWin.windows).toBe(moved.windows)
    const groupOnBotWin = assignWindowClaim(moved.windows, 'win-bot-3', groupClaim(home.id, 'g1'))
    expect(groupOnBotWin.windows).toBe(moved.windows)

    const withFloating = assignWindowClaim(
      moved.windows,
      'win-bot-3',
      wsClaim(FLOATING_TERMINAL_WORKTREE_ID)
    )
    expect(withFloating.windows[0].claims).toHaveLength(2)
    expect(isBotWindowClaims(withFloating.windows[0].claims)).toBe(true)

    const projWin = assignWindowClaim([], 'win-proj-a', projClaim('repoA')).windows
    expect(assignWindowClaim(projWin, 'win-proj-a', botClaim('bot-home-1')).windows).toBe(projWin)
  })

  it('8. restore: missing local home drops; paired-host home kept; unknown claim kind treated as unrestorable', () => {
    const localHome = folderWorkspaceKey('bot-local')
    const pairedHost: ExecutionHostId = 'runtime:env-prod'
    const pairedHome = folderWorkspaceKey('bot-remote')
    const localClaim = botClaim('bot-local', 'bot-1')
    const missingClaim = botClaim('bot-gone', 'bot-2')
    const pairedClaim = botClaim('bot-remote', 'bot-3', pairedHost)
    const nestedWsClaim = wsClaim('repoA::/w1', 'i1')
    const nestedTabClaim = groupClaim(localHome, 'g-chat-2')
    const catalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set([projectIdentityOf(HOST, 'repoA')]),
      existingFolderWorkspaces: new Set([wsId(localHome, HOST)]),
      existingBotIdsByHome: new Map([[wsId(localHome, HOST), 'bot-1']])
    }

    expect(isWindowClaimRestorable(localClaim, catalog)).toBe(true)
    expect(isWindowClaimRestorable(missingClaim, catalog)).toBe(false)
    expect(isWindowClaimRestorable(pairedClaim, catalog)).toBe(true)
    expect(isWindowClaimRestorable(botClaim('bot-local', 'wrong-bot-id'), catalog)).toBe(false)
    expect(isWindowClaimRestorable(localClaim, { ...catalog, botsDisabled: true })).toBe(false)
    expect(isWindowClaimRestorable(pairedClaim, { ...catalog, botsDisabled: true })).toBe(false)

    const encoded = encodeWindowOwnershipPayload({
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [localClaim],
      view: EMPTY_VIEW
    })
    expect(encoded.v).toBe(1)
    expect(decodeWindowOwnershipPayload(encoded)).toEqual(encoded)
    expect(cloneWindowClaim(localClaim)).toEqual(localClaim)
    expect(claimItemIdentity(localClaim)).toBe(`bot:${HOST}|${localHome}`)

    expect(
      parseWindowClaim({
        kind: 'bot',
        hostId: HOST,
        homeWorkspaceKey: 'repoA::/not-folder',
        botId: 'b1'
      })
    ).toBeNull()
    expect(
      parseWindowClaim({ kind: 'bot', hostId: HOST, homeWorkspaceKey: localHome, botId: '' })
    ).toBeNull()
    expect(
      decodeWindowOwnershipPayload({
        v: 1,
        claims: [localClaim, botClaim('bot-other', 'b2')],
        view: EMPTY_VIEW
      })
    ).toBeNull()
    const unknownKindPayload = {
      v: 1,
      claims: [{ kind: 'future-window-kind', hostId: HOST, id: 'x' }],
      view: EMPTY_VIEW
    }
    expect(decodeWindowOwnershipPayload(unknownKindPayload)).toBeNull()

    const pruned = pruneRestoredWindowClaims(
      [
        persisted('win-tab-5', 'tab', [nestedTabClaim], { parentWindowKey: 'win-bot-3' }),
        persisted('win-ws-4', 'workspace', [nestedWsClaim], { parentWindowKey: 'win-bot-3' }),
        persisted('win-bot-gone', 'bot', [missingClaim]),
        persisted('win-bot-paired', 'bot', [pairedClaim]),
        persisted('win-bot-3', 'bot', [localClaim]),
        persisted('win-proj-2', 'project', [projClaim('repoA')]),
        { windowKey: 'win-unknown-kind', kind: 'bot', payload: unknownKindPayload }
      ],
      catalog
    )
    expect(pruned.restorable.map((entry) => entry.windowKey)).toEqual([
      'win-proj-2',
      'win-bot-paired',
      'win-bot-3',
      'win-ws-4',
      'win-tab-5'
    ])
    expect([...pruned.prunedWindowKeys].sort()).toEqual(['win-bot-gone', 'win-unknown-kind'])
    expect(pruned.restorable.find((e) => e.windowKey === 'win-ws-4')?.parentWindowKey).toBe(
      'win-bot-3'
    )
    expect(pruned.restorable.find((e) => e.windowKey === 'win-tab-5')?.parentWindowKey).toBe(
      'win-bot-3'
    )

    const reserved = desiredOwners(pruned.windowClaims, [], EMPTY_WORKSPACE_MEMBERSHIP_ROOTS)
    expect(ownerOf(reserved, wsId(pairedHome, pairedHost))).toBe('win-bot-paired')
    expect(ownerOf(reserved, wsId(localHome, HOST))).toBe('win-bot-3')
  })

  it('9. group claim on the home (chat in a tab window) stays in tab window as bot pops out and moves back (N4, N5)', () => {
    const home = folderRow('bot-home-1')
    const w1 = wt('repoA::/w1', 'repoA', { instanceId: 'i1' })
    const rows = [home, w1]
    const folderRecordOf = folderParentsOf([[w1, 'bot-home-1']])
    const idHome = wsId(home.id)
    const idW1 = wsId(w1.id)
    const layoutGroups: LayoutGroupsByWorkspace = new Map([
      [
        idHome,
        new Map([
          ['g-home', ['tab-home-chat', 'tab-chat-a']],
          ['g-side', ['tab-chat-b']]
        ])
      ]
    ])

    // Pop out side chat from main first, then pop out the bot.
    const tabOnly = assignWindowClaim([], 'win-tab-4', groupClaim(home.id, 'g-side')).windows
    const { desired: desiredTabOnly } = resolveAndCheck({
      windows: tabOnly,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'main', [idW1]: 'main' },
      layoutGroups
    })
    const levelsTabOnly: OwnershipLevels = {
      workspaces: desiredTabOnly,
      groups: desiredGroupOwners(tabOnly, layoutGroups)
    }
    expect(ownerOfGroup(levelsTabOnly, idHome, 'g-home')).toBe('main')
    expect(ownerOfGroup(levelsTabOnly, idHome, 'g-side')).toBe('win-tab-4')

    // Pop out the bot while the side chat is in win-tab-4 (N4).
    const botAndTab = assignWindowClaim(tabOnly, 'win-bot-2', botClaim('bot-home-1')).windows
    const { roots: rootsBotAndTab, desired: desiredBotAndTab } = resolveAndCheck({
      windows: botAndTab,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'win-bot-2', [idW1]: 'win-bot-2' },
      layoutGroups
    })
    const levelsBotAndTab: OwnershipLevels = {
      workspaces: desiredBotAndTab,
      groups: desiredGroupOwners(botAndTab, layoutGroups)
    }
    expect(ownerOfGroup(levelsBotAndTab, idHome, 'g-home')).toBe('win-bot-2')
    expect(ownerOfGroup(levelsBotAndTab, idHome, 'g-side')).toBe('win-tab-4')
    expect(
      parentWindowKeyOfClaim(groupClaim(home.id, 'g-side'), botAndTab, rootsBotAndTab, 'win-tab-4')
    ).toBe('win-bot-2')

    // Move the bot back to main while the tab window stays open (N5).
    const botBack = releaseWindowClaims(botAndTab, 'win-bot-2')
    expect(botBack.windowsToClose).toEqual(['win-bot-2'])
    const { roots: rootsBack, desired: desiredBack } = resolveAndCheck({
      windows: botBack.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'main', [idW1]: 'main' },
      layoutGroups
    })
    const levelsBack: OwnershipLevels = {
      workspaces: desiredBack,
      groups: desiredGroupOwners(botBack.windows, layoutGroups)
    }
    expect(ownerOfGroup(levelsBack, idHome, 'g-home')).toBe('main')
    expect(ownerOfGroup(levelsBack, idHome, 'g-side')).toBe('win-tab-4')
    expect(
      parentWindowKeyOfClaim(groupClaim(home.id, 'g-side'), botBack.windows, rootsBack, 'win-tab-4')
    ).toBeUndefined()
  })

  it('parses BotOpenRequest strictly for every §4.3 target and rejects malformed payloads', () => {
    const homeKey = folderWorkspaceKey('bot-home-1')
    const validTargets = [
      { kind: 'chat', sessionId: 'sess-1' },
      { kind: 'newChat' },
      { kind: 'item', uid: 'item-42' },
      { kind: 'settings' },
      { kind: 'connectors' },
      { kind: 'people' }
    ] as const
    for (const target of validTargets) {
      expect(parseBotOpenTarget(target)).toEqual(target)
      const req = { hostId: HOST, homeWorkspaceKey: homeKey, botId: 'bot-1', target }
      expect(parseBotOpenRequest(req)).toEqual(req)
    }
    for (const bad of [
      { kind: 'chat', sessionId: '' },
      { kind: 'item', uid: '' },
      { kind: 'unknown' }
    ]) {
      expect(parseBotOpenTarget(bad)).toBeNull()
    }
    for (const badReq of [
      {
        hostId: HOST,
        homeWorkspaceKey: 'repoA::/not-folder',
        botId: 'bot-1',
        target: { kind: 'settings' }
      },
      {
        hostId: 'bad-host',
        homeWorkspaceKey: homeKey,
        botId: 'bot-1',
        target: { kind: 'newChat' }
      },
      { hostId: HOST, homeWorkspaceKey: homeKey, botId: '', target: { kind: 'people' } }
    ]) {
      expect(parseBotOpenRequest(badReq)).toBeNull()
    }
  })
})

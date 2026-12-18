import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../workspace/identity/workspace-scope'
import type { CrossStoreWorkspaceLineage, WorktreeLineage } from '../worktree/lineage-types'
import {
  OWN_LINEAGE_STORE_KEY,
  type CrossStoreLineageView
} from '../worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../worktree/types'
import { parseBotOpenRequest, parseBotOpenTarget } from './bot-open-request'
import { parseOpenInMainWindowRequest } from './main-window-view-request'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveLineageMembershipFromParents,
  resolveWorkspaceMembershipRoots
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
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  claimedBotHomesOf,
  cloneWindowClaim,
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  hasMembershipClaim,
  isBotWindowClaims,
  parseWindowClaim,
  projectIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import {
  desiredGroupOwners,
  ownerOfGroup,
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
  HOST,
  botClaim,
  folderParentsOf,
  groupClaim,
  resolveAndCheck
} from './window-bot-claims.test-fixture'
import {
  EMPTY_VIEW,
  applyDiff,
  folderRow,
  lineageEdge,
  persisted,
  projClaim,
  wsClaim,
  wsId,
  wt
} from './window-ownership.test-fixture'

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
      expected: { [idHome]: 'main', [id1]: 'win-ws-1', [id2]: 'main' }
    })
    expect(
      parentWindowKeyOfClaim(wsClaim(w1.id, 'i1'), botClosed.windows, rootsAfter, 'win-ws-1')
    ).toBeUndefined()

    // M29: a stale-instanceId workspace claim on a bot worker falls through to the bot window.
    const staleWs = assignWindowClaim(
      assignWindowClaim([], 'win-ws-stale', wsClaim(w1.id, 'old-instance')).windows,
      'win-bot-2',
      botClaim('bot-home-1')
    ).windows
    resolveAndCheck({
      windows: staleWs,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'win-bot-2', [id1]: 'win-bot-2', [id2]: 'win-bot-2' }
    })
  })

  it('4. new worker row under home resolves to bot window, regardless of row order (M18), including child and cross-store', () => {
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
    const folderRecordOf = folderParentsOf([[w1, 'bot-home-1']])
    const lineageById = { [w1Child.id]: lineageEdge(w1Child, w1) }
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

    resolveAndCheck({ windows, rows: [home], expected: { [idHome]: 'win-bot-2' } })
    resolveAndCheck({
      windows,
      rows: [w1, home],
      folderRecordOf,
      expected: { [idHome]: 'win-bot-2', [id1]: 'win-bot-2' }
    })
    // M18: child listed before parent and home hits the cached-row branch for w1 and home.
    for (const orderedRows of [
      [w1Child, w1, home, remoteWorker],
      [home, w1, w1Child, remoteWorker]
    ]) {
      resolveAndCheck({
        windows,
        rows: orderedRows,
        folderRecordOf,
        lineageById,
        crossStoreLineage,
        expected: {
          [idHome]: 'win-bot-2',
          [id1]: 'win-bot-2',
          [idChild]: 'win-bot-2',
          [idRemote]: 'win-bot-2'
        }
      })
    }
  })

  it('5. re-parenting, nested claimed homes (nearest wins, M20b), and cyclic lineage (M20)', () => {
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
      expected: { [idHome]: 'win-bot-2', [idWs]: 'win-proj-a', [idRoot]: 'win-proj-a' }
    })
    const { desired: underBot } = resolveAndCheck({
      windows,
      rows,
      folderRecordOf: folderParentsOf([[ws, 'bot-home-1']]),
      expected: { [idHome]: 'win-bot-2', [idWs]: 'win-bot-2', [idRoot]: 'win-proj-a' }
    })
    expect(diffWorkspaceOwners(beforeHandover, underBot).batches).toEqual([
      { fromWindowKey: 'win-proj-a', toWindowKey: 'win-bot-2', workspaces: [idWs] }
    ])
    const { desired: backOut } = resolveAndCheck({
      windows,
      rows,
      lineageById: { [ws.id]: lineageEdge(ws, projRoot) },
      expected: { [idHome]: 'win-bot-2', [idWs]: 'win-proj-a', [idRoot]: 'win-proj-a' }
    })
    expect(diffWorkspaceOwners(underBot, backOut).batches).toEqual([
      { fromWindowKey: 'win-bot-2', toWindowKey: 'win-proj-a', workspaces: [idWs] }
    ])

    // M20b: nested claimed bot homes (h2 under h1's worker w1) resolve each row to its nearest claimed home.
    const h2 = { ...folderRow('bot-home-2'), instanceId: 'bot-home-2' }
    const w2 = wt('repoB::/w2', 'repoB', { instanceId: 'iw2' })
    const nestedWins = assignWindowClaim(
      assignWindowClaim([], 'win-bot-1', botClaim('bot-home-1')).windows,
      'win-bot-2',
      botClaim('bot-home-2')
    ).windows
    resolveAndCheck({
      windows: nestedWins,
      rows: [w2, h2, ws, home],
      folderRecordOf: folderParentsOf([
        [ws, 'bot-home-1'],
        [w2, 'bot-home-2']
      ]),
      lineageById: { [h2.id]: lineageEdge(h2, ws) },
      expected: {
        [idHome]: 'win-bot-1',
        [idWs]: 'win-bot-1',
        [wsId(h2.id)]: 'win-bot-2',
        [wsId(w2.id)]: 'win-bot-2'
      }
    })

    // M20: cyclic lineage containing a claimed bot home still resolves cycle nodes and tails to that home.
    const cycTail = wt('repoA::/tail', 'repoA', { instanceId: 't' })
    const cycA = wt('repoA::/cycA', 'repoA', { instanceId: 'ca' })
    const cycB = wt('repoA::/cycB', 'repoA', { instanceId: 'cb' })
    const rowsById = new Map<string, Worktree>([
      [wsId(cycTail.id), cycTail],
      [wsId(cycA.id), cycA],
      [wsId(home.id), home],
      [wsId(cycB.id), cycB]
    ])
    const parents = new Map<string, Worktree>([
      [wsId(cycTail.id), cycA],
      [wsId(cycA.id), home],
      [wsId(home.id), cycB],
      [wsId(cycB.id), cycA]
    ])
    const cyclic = resolveLineageMembershipFromParents(rowsById, parents, new Set([idHome]))
    expect(cyclic.botHomeByIdentity.get(wsId(cycTail.id))).toBe(idHome)
    expect(cyclic.botHomeByIdentity.get(wsId(cycA.id))).toBe(idHome)
    expect(cyclic.botHomeByIdentity.get(idHome)).toBe(idHome)
    expect(cyclic.botHomeByIdentity.get(wsId(cycB.id))).toBe(idHome)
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

    // Multi-claim bot windows admit additional bot claims + floating terminal (W11), never project/workspace/group.
    const secondBotSameWin = assignWindowClaim(moved.windows, 'win-bot-3', botClaim('bot-home-2'))
    expect(secondBotSameWin.windows[0].claims).toHaveLength(2)
    expect(isBotWindowClaims(secondBotSameWin.windows[0].claims)).toBe(true)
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

    // K1 / B7: a workspace claim on a bot's home and a bot claim on that home are mutually exclusive.
    expect(assignWindowClaim(moved.windows, 'win-ws-home', wsClaim(home.id)).windows).toBe(
      moved.windows
    )
    const homeInWs = assignWindowClaim([], 'win-ws-home', wsClaim(home.id)).windows
    const botEvictsWs = assignWindowClaim(homeInWs, 'win-bot-4', botClaim('bot-home-1'))
    expect(botEvictsWs.windowsToClose).toEqual(['win-ws-home'])
    resolveAndCheck({
      windows: botEvictsWs.windows,
      rows,
      folderRecordOf,
      expected: { [idHome]: 'win-bot-4', [id1]: 'win-bot-4' }
    })
    // Even on hand-crafted conflicting claims (both live and absent-row reserve), the bot window owns the home (M3b).
    const conflicting: WindowClaims[] = [
      { windowKey: 'win-ws-home', claims: [wsClaim(home.id)] },
      { windowKey: 'win-bot-4', claims: [botClaim('bot-home-1')] }
    ]
    const liveConflict = desiredOwners(
      conflicting,
      rows,
      resolveWorkspaceMembershipRoots({ rows, folderRecordOf }, claimedBotHomesOf(conflicting))
    )
    expect(ownerOf(liveConflict, idHome)).toBe('win-bot-4')
    expect(ownerOf(liveConflict, id1)).toBe('win-bot-4')
    expect(ownerOf(desiredOwners(conflicting, [], EMPTY_WORKSPACE_MEMBERSHIP_ROOTS), idHome)).toBe(
      'win-bot-4'
    )
  })

  it('8. restore: missing/archived local home drops; stale home ws-claim pruned; paired-host kept; unknown kind drops', () => {
    const localHome = folderWorkspaceKey('bot-local')
    const archivedHome = folderWorkspaceKey('bot-archived')
    const noFolderHome = folderWorkspaceKey('bot-no-folder')
    const pairedHost: ExecutionHostId = 'runtime:env-prod'
    const pairedHome = folderWorkspaceKey('bot-remote')
    const localClaim = botClaim('bot-local', 'bot-1')
    const missingClaim = botClaim('bot-gone', 'bot-2')
    const pairedClaim = botClaim('bot-remote', 'bot-3', pairedHost)
    const nestedWsClaim = wsClaim('repoA::/w1', 'i1')
    const nestedTabClaim = groupClaim(localHome, 'g-chat-2')
    const catalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set([projectIdentityOf(HOST, 'repoA')]),
      existingFolderWorkspaces: new Set([wsId(localHome, HOST), wsId(archivedHome, HOST)]),
      archivedWorkspaces: new Set([wsId(archivedHome, HOST)]),
      existingBotIdsByHome: new Map([
        [wsId(localHome, HOST), 'bot-1'],
        [wsId(archivedHome, HOST), 'bot-arch'],
        [wsId(noFolderHome, HOST), 'bot-nf']
      ])
    }

    expect(isWindowClaimRestorable(localClaim, catalog)).toBe(true)
    expect(isWindowClaimRestorable(missingClaim, catalog)).toBe(false)
    expect(isWindowClaimRestorable(pairedClaim, catalog)).toBe(true)
    expect(isWindowClaimRestorable(botClaim('bot-local', 'wrong-bot-id'), catalog)).toBe(false)
    // M12 & M12b: archived home or missing local folder drops even when present in existingBotIdsByHome.
    expect(isWindowClaimRestorable(botClaim('bot-archived', 'bot-arch'), catalog)).toBe(false)
    expect(isWindowClaimRestorable(botClaim('bot-no-folder', 'bot-nf'), catalog)).toBe(false)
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
    const multiBotPayload = {
      v: 1 as const,
      claims: [localClaim, botClaim('bot-other', 'b2')],
      view: EMPTY_VIEW
    }
    expect(decodeWindowOwnershipPayload(multiBotPayload)).toEqual(multiBotPayload)
    expect(
      decodeWindowOwnershipPayload({
        v: 1,
        claims: [localClaim, projClaim('repoA')],
        view: EMPTY_VIEW
      })
    ).toBeNull()
    const unknownKindPayload = {
      v: 1,
      claims: [{ kind: 'future-window-kind', hostId: HOST, id: 'x' }],
      view: EMPTY_VIEW
    }
    expect(decodeWindowOwnershipPayload(unknownKindPayload)).toBeNull()

    // K1: a stale workspace record on the bot's home is pruned because bots restore before workspaces.
    const pruned = pruneRestoredWindowClaims(
      [
        persisted('win-tab-5', 'tab', [nestedTabClaim], { parentWindowKey: 'win-bot-3' }),
        persisted('win-ws-4', 'workspace', [nestedWsClaim], { parentWindowKey: 'win-bot-3' }),
        persisted('win-ws-dup-home', 'workspace', [wsClaim(localHome)]),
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
    expect([...pruned.prunedWindowKeys].sort()).toEqual([
      'win-bot-gone',
      'win-unknown-kind',
      'win-ws-dup-home'
    ])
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
    // Tab parents come from persistedParentOf(state.applied.get(home)), leaving parentWindowKeyOfClaim inert on groups.
    expect(ownerOf(desiredBotAndTab, idHome)).toBe('win-bot-2')
    expect(
      parentWindowKeyOfClaim(groupClaim(home.id, 'g-side'), botAndTab, rootsBotAndTab, 'win-tab-4')
    ).toBeUndefined()

    const botBack = releaseWindowClaims(botAndTab, 'win-bot-2')
    expect(botBack.windowsToClose).toEqual(['win-bot-2'])
    const { desired: desiredBack } = resolveAndCheck({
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
  })

  it('parses BotOpenRequest strictly for every §4.3 target and optional payload, plus OpenInMainWindowRequest automation fields', () => {
    const homeKey = folderWorkspaceKey('bot-home-1')
    const validTargets = [
      { kind: 'chat', sessionId: 'sess-1' },
      { kind: 'chat', sessionId: 'sess-1', draft: 'Set up webhook events' },
      { kind: 'chat', sessionId: 'sess-1', itemId: 'item-99' },
      { kind: 'chat', sessionId: 'sess-1', draft: 'Check item', itemId: 'item-99' },
      { kind: 'newChat' },
      { kind: 'item', uid: 'item-42' },
      { kind: 'itemNumber', number: 12 },
      { kind: 'settings' },
      { kind: 'settings', place: 'memory-history' },
      { kind: 'connectors' },
      { kind: 'connectors', entryKey: 'slack' },
      { kind: 'people' }
    ] as const
    for (const target of validTargets) {
      expect(parseBotOpenTarget(target)).toEqual(target)
      const req = { hostId: HOST, homeWorkspaceKey: homeKey, botId: 'bot-1', target }
      expect(parseBotOpenRequest(req)).toEqual(req)
    }
    for (const bad of [
      { kind: 'chat', sessionId: '' },
      { kind: 'chat', sessionId: 'sess-1', draft: '' },
      { kind: 'chat', sessionId: 'sess-1', itemId: '' },
      { kind: 'item', uid: '' },
      { kind: 'itemNumber', number: 0 },
      { kind: 'itemNumber', number: -1 },
      { kind: 'itemNumber', number: 1.5 },
      { kind: 'itemNumber', number: '12' },
      { kind: 'settings', place: 'not-a-place' },
      { kind: 'connectors', entryKey: '' },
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

    const runNavReq = {
      view: 'automations',
      automationRunNavigation: { automationId: 'auto-1', runId: 'run-7', hostId: HOST }
    }
    expect(parseOpenInMainWindowRequest(runNavReq)).toEqual(runNavReq)
    const botFilterReq = {
      view: 'automations',
      automationBotFilter: { workspaceId: homeKey, name: 'Layout owner', hostId: HOST }
    }
    expect(parseOpenInMainWindowRequest(botFilterReq)).toEqual(botFilterReq)
    expect(
      parseOpenInMainWindowRequest({
        view: 'automations',
        automationRunNavigation: { automationId: '', runId: null, hostId: HOST }
      })
    ).toBeNull()
    expect(
      parseOpenInMainWindowRequest({
        view: 'automations',
        automationBotFilter: { workspaceId: homeKey, name: 'Bot', hostId: 'bad-host' }
      })
    ).toBeNull()

    const tasksReq = {
      view: 'tasks',
      taskPreselectedRepoId: 'repo-1',
      taskReplaceRepoSelection: true,
      taskSource: 'gitlab'
    }
    expect(parseOpenInMainWindowRequest(tasksReq)).toEqual(tasksReq)
    expect(
      parseOpenInMainWindowRequest({
        view: 'tasks',
        taskPreselectedRepoId: ''
      })
    ).toBeNull()
    expect(
      parseOpenInMainWindowRequest({
        view: 'tasks',
        taskReplaceRepoSelection: 'yes'
      })
    ).toBeNull()
    expect(
      parseOpenInMainWindowRequest({
        view: 'tasks',
        taskSource: 'invalid'
      })
    ).toBeNull()
  })
})

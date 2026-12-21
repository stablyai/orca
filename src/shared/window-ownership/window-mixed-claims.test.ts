import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../execution-host/execution-host'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { assignWindowClaims } from './window-claim-batch-mutations'
import { assignWindowClaim } from './window-claim-mutations'
import { pruneRestoredWindowClaims, type RestoreCatalogSnapshot } from './window-claim-restore'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  isBotWindowClaims,
  parseWindowClaim,
  projectIdentityOf,
  type WindowClaim
} from './window-claims'
import { HOST, botClaim } from './window-bot-claims.test-fixture'
import { EMPTY_VIEW, persisted, projClaim, wsClaim, wsId } from './window-ownership.test-fixture'

describe('mixed sidebar window codec and restore', () => {
  it('round-trips [bot, workspace, bot] and [workspace, bot, workspace] and stays readable by the previous-release decoder', () => {
    const bot1 = botClaim('bot-1', 'b1')
    const bot2 = botClaim('bot-2', 'b2')
    const ws1 = wsClaim('repoA::/w1', 'i1')
    const ws2 = wsClaim('repoA::/w2', 'i2')
    const home1 = folderWorkspaceKey('bot-1')

    const botFirstPayload = {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [bot1, ws1, bot2] as const,
      view: {
        activeWorkspace: { hostId: bot1.hostId, workspaceKey: ws1.workspaceKey },
        activeRepoId: null
      }
    }
    const encodedBotFirst = JSON.parse(
      JSON.stringify(encodeWindowOwnershipPayload(botFirstPayload))
    )
    expect(encodedBotFirst.claims).toEqual([bot1, bot2])
    expect(encodedBotFirst.mixedClaims).toEqual([{ index: 1, claim: ws1 }])
    expect(decodeWindowOwnershipPayload(encodedBotFirst)).toEqual(botFirstPayload)

    const wsFirstPayload = {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [ws1, bot1, ws2] as const,
      view: { activeWorkspace: { hostId: ws1.hostId, workspaceKey: home1 }, activeRepoId: null }
    }
    const encodedWsFirst = JSON.parse(JSON.stringify(encodeWindowOwnershipPayload(wsFirstPayload)))
    expect(encodedWsFirst.claims).toEqual([ws1, ws2])
    expect(encodedWsFirst.mixedClaims).toEqual([{ index: 1, claim: bot1 }])
    expect(decodeWindowOwnershipPayload(encodedWsFirst)).toEqual(wsFirstPayload)

    expect(
      encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [bot1, bot2],
        view: EMPTY_VIEW
      })
    ).not.toHaveProperty('mixedClaims')

    // Previous-release decoder: ignores unknown `mixedClaims`, rejects mixed `claims`, and matches `record.kind`.
    const previousReleaseDecode = (
      raw: Record<string, unknown>,
      recordKind: 'bot' | 'workspace'
    ) => {
      if (raw.v !== 1 || !Array.isArray(raw.claims) || raw.claims.length === 0) {
        return null
      }
      const claims: WindowClaim[] = []
      for (const item of raw.claims) {
        const parsed = parseWindowClaim(item)
        if (!parsed) {
          return null
        }
        claims.push(parsed)
      }
      if (claims.some((claim) => claim.kind === 'bot') && !isBotWindowClaims(claims)) {
        return null
      }
      if (claims[0].kind !== recordKind) {
        return null
      }
      return claims
    }
    expect(previousReleaseDecode(encodedBotFirst, 'bot')).toEqual([bot1, bot2])
    expect(previousReleaseDecode(encodedWsFirst, 'workspace')).toEqual([ws1, ws2])

    // Project windows stay project-only in the codec.
    expect(
      decodeWindowOwnershipPayload({
        v: 1,
        claims: [projClaim('repoA')],
        mixedClaims: [{ index: 1, claim: bot1 }],
        view: EMPTY_VIEW
      })
    ).toBeNull()
    expect(
      decodeWindowOwnershipPayload({
        v: 1,
        claims: [projClaim('repoA'), ws1],
        view: EMPTY_VIEW
      })
    ).toBeNull()
  })

  it('restores mixed windows in K1 bot tier and survives partial pruning by re-deriving kind and activeWorkspace', () => {
    const bot1 = botClaim('bot-1', 'b1')
    const bot2 = botClaim('bot-2', 'b2')
    const ws1 = wsClaim('repoA::/w1', 'i1')
    const ws2 = wsClaim('repoA::/w2', 'i2')
    const home1 = folderWorkspaceKey('bot-1')
    const home2 = folderWorkspaceKey('bot-2')

    const catalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set([projectIdentityOf(HOST, 'repoA')]),
      existingFolderWorkspaces: new Set([wsId(home1), wsId(home2)]),
      existingBotIdsByHome: new Map([
        [wsId(home1), 'b1'],
        [wsId(home2), 'b2']
      ])
    }

    const encodedWsFirst = JSON.parse(
      JSON.stringify(
        encodeWindowOwnershipPayload({
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [ws1, bot1, ws2],
          view: { activeWorkspace: { hostId: ws1.hostId, workspaceKey: home1 }, activeRepoId: null }
        })
      )
    )
    const restoredMixed = pruneRestoredWindowClaims(
      [
        {
          windowKey: 'win-stale-home',
          kind: 'workspace',
          payload: persisted('win-stale-home', 'workspace', [wsClaim(home1)]).payload
        },
        { windowKey: 'win-ws-mixed', kind: 'workspace', payload: encodedWsFirst }
      ],
      catalog
    )
    expect(restoredMixed.restorable.map((entry) => entry.windowKey)).toEqual(['win-ws-mixed'])
    expect(restoredMixed.restorable[0].payload.claims).toEqual([ws1, bot1, ws2])
    expect(restoredMixed.prunedWindowKeys).toEqual(['win-stale-home'])

    const encodedBotFirst = JSON.parse(
      JSON.stringify(
        encodeWindowOwnershipPayload({
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [bot1, ws1, bot2],
          view: {
            activeWorkspace: { hostId: bot1.hostId, workspaceKey: home1 },
            activeRepoId: null
          }
        })
      )
    )
    const survivedAsWorkspace = pruneRestoredWindowClaims(
      [{ windowKey: 'win-bot-mixed', kind: 'bot', payload: encodedBotFirst }],
      { ...catalog, botsDisabled: true }
    )
    expect(survivedAsWorkspace.restorable).toHaveLength(1)
    expect(survivedAsWorkspace.restorable[0].kind).toBe('workspace')
    expect(survivedAsWorkspace.restorable[0].payload.claims).toEqual([ws1])
    expect(survivedAsWorkspace.restorable[0].payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: ws1.workspaceKey
    })

    const wsOnlyArchived = JSON.parse(
      JSON.stringify(
        encodeWindowOwnershipPayload({
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [ws1, bot1],
          view: {
            activeWorkspace: { hostId: ws1.hostId, workspaceKey: ws1.workspaceKey },
            activeRepoId: null
          }
        })
      )
    )
    const survivedAsBot = pruneRestoredWindowClaims(
      [{ windowKey: 'win-ws-mixed', kind: 'workspace', payload: wsOnlyArchived }],
      { ...catalog, archivedWorkspaces: new Set([wsId(ws1.workspaceKey)]) }
    )
    expect(survivedAsBot.restorable).toHaveLength(1)
    expect(survivedAsBot.restorable[0].kind).toBe('bot')
    expect(survivedAsBot.restorable[0].payload.claims).toEqual([bot1])
    expect(survivedAsBot.restorable[0].payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: home1
    })
  })

  it('never allows a bot and its home workspace to be claimed twice across restore or batch assign', () => {
    const pairedHost = 'runtime:env-prod' as ExecutionHostId
    const bot1Home = folderWorkspaceKey('home-1')
    const bot2Home = folderWorkspaceKey('home-2')
    const pairedBot1 = {
      kind: 'bot' as const,
      hostId: pairedHost,
      homeWorkspaceKey: bot1Home,
      botId: 'b1'
    }
    const pairedBot2 = {
      kind: 'bot' as const,
      hostId: pairedHost,
      homeWorkspaceKey: bot2Home,
      botId: 'b2'
    }
    const pairedWsHome1 = { kind: 'workspace' as const, hostId: pairedHost, workspaceKey: bot1Home }
    const pairedWsHome2 = { kind: 'workspace' as const, hostId: pairedHost, workspaceKey: bot2Home }
    const emptyCatalog: RestoreCatalogSnapshot = {
      registeredProjects: new Set(),
      existingFolderWorkspaces: new Set()
    }

    // 1. Restore: [A: [unrelatedBot, ws(homeOfBot2)], B: [bot2]] drops ws(homeOfBot2) regardless of order.
    const encodedA = JSON.parse(
      JSON.stringify(
        encodeWindowOwnershipPayload({
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [pairedBot1, pairedWsHome2],
          view: EMPTY_VIEW
        })
      )
    )
    const encodedB = JSON.parse(
      JSON.stringify(
        encodeWindowOwnershipPayload({
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [pairedBot2],
          view: EMPTY_VIEW
        })
      )
    )
    const restoredAB = pruneRestoredWindowClaims(
      [
        { windowKey: 'win-a', kind: 'bot', payload: encodedA },
        { windowKey: 'win-b', kind: 'bot', payload: encodedB }
      ],
      emptyCatalog
    )
    expect(restoredAB.restorable.find((r) => r.windowKey === 'win-a')?.payload.claims).toEqual([
      pairedBot1
    ])
    expect(restoredAB.restorable.find((r) => r.windowKey === 'win-b')?.payload.claims).toEqual([
      pairedBot2
    ])

    // 2. Restore: single mixed record holding both bot and its own home keeps only the bot in either order.
    for (const pair of [
      [pairedWsHome1, pairedBot1],
      [pairedBot1, pairedWsHome1]
    ] as const) {
      const encodedSingle = JSON.parse(
        JSON.stringify(
          encodeWindowOwnershipPayload({
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: pair,
            view: EMPTY_VIEW
          })
        )
      )
      const restoredSingle = pruneRestoredWindowClaims(
        [{ windowKey: 'win-single', kind: pair[0].kind, payload: encodedSingle }],
        emptyCatalog
      )
      expect(restoredSingle.restorable).toHaveLength(1)
      expect(restoredSingle.restorable[0].payload.claims).toEqual([pairedBot1])
    }

    // 3. Batch assign rejects a batch containing both a bot and its own home workspace in either order.
    expect(assignWindowClaims([], 'win-x', [pairedBot1, pairedWsHome1]).windows).toEqual([])
    expect(assignWindowClaims([], 'win-x', [pairedWsHome1, pairedBot1]).windows).toEqual([])

    // 4. Single assign of a bot into a window holding its home workspace evicts the stale workspace claim.
    const evictSameWindow = assignWindowClaim(
      [{ windowKey: 'win-x', claims: [pairedWsHome1] }],
      'win-x',
      pairedBot1
    )
    expect(evictSameWindow.windows).toEqual([{ windowKey: 'win-x', claims: [pairedBot1] }])
  })
})

import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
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
})

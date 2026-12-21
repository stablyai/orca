import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { folderWorkspaceRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { resolveWindowClaimMembershipRoots } from './project-membership-roots'
import { assignWindowClaim, releaseWindowClaims } from './window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type BotWindowClaim,
  type GroupWindowClaim,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceWindowClaim
} from './window-claims'
import {
  formatQualifiedWindowClaimLabel,
  formatWindowClaimsTitle,
  formatWindowClaimsTitleParts,
  formatWorkspaceWindowClaimLabel,
  selectWindowTitleClaims
} from './window-claim-title-format'
import { planWindowMoveAction, planWindowMoveDestinations } from './window-move-planner'
import { desiredOwners, ownerByWorkspaceRecord } from './window-owner-resolution'
import { releaseOwnersByWorkspaceOf, resolveClaimReleaseOwner } from './window-release-owners'
import { botClaim as fixtureBotClaim, folderParentsOf } from './window-bot-claims.test-fixture'
import { folderRow, lineageEdge, wsId, wt } from './window-ownership.test-fixture'

const HOST = LOCAL_EXECUTION_HOST_ID

const wsClaim = (workspaceKey: string): WorkspaceWindowClaim => ({
  kind: 'workspace',
  hostId: HOST,
  workspaceKey
})

const botClaim = (
  botId: string,
  homeWorkspaceKey = folderWorkspaceKey(`home-${botId}`)
): BotWindowClaim => ({
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey,
  botId
})

const projClaim = (repoId: string): ProjectWindowClaim => ({
  kind: 'project',
  hostId: HOST,
  repoId
})

const groupClaim = (workspaceKey: string, groupId = 'g1'): GroupWindowClaim => ({
  kind: 'group',
  hostId: HOST,
  workspaceKey,
  groupId
})

const floatingClaim: WorkspaceWindowClaim = {
  kind: 'workspace',
  hostId: HOST,
  workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
}

describe('shared window move planner', () => {
  const botMain = botClaim('bot-main')
  const botSolo = botClaim('bot-solo')
  const botMultiA = botClaim('bot-multi-a')
  const botMultiB = botClaim('bot-multi-b')
  const wsMain = wsClaim('repo-a::/tmp/ws-main')
  const wsSolo = wsClaim('repo-a::/tmp/ws-solo')
  const wsMultiA = wsClaim('repo-a::/tmp/ws-multi-a')
  const wsMultiB = wsClaim('repo-a::/tmp/ws-multi-b')
  const wsInheritedInProj = wsClaim('repo-b::/tmp/ws-in-proj')
  const projMain = projClaim('repo-a')
  const projPopped = projClaim('repo-b')

  const baseWindows: readonly WindowClaims[] = [
    { windowKey: 'win-bot-solo', windowNumber: 2, claims: [botSolo] },
    { windowKey: 'win-bot-multi', windowNumber: 3, claims: [botMultiA, botMultiB] },
    { windowKey: 'win-ws-solo', windowNumber: 4, claims: [wsSolo] },
    { windowKey: 'win-ws-multi', windowNumber: 5, claims: [wsMultiA, wsMultiB] },
    { windowKey: 'win-proj', windowNumber: 6, claims: [projPopped] },
    { windowKey: 'win-tab', windowNumber: 7, claims: [groupClaim(wsMain.workspaceKey)] }
  ]

  const baseOwners: Record<string, string> = {
    [workspaceIdentityOf(HOST, botSolo.homeWorkspaceKey)]: 'win-bot-solo',
    [workspaceIdentityOf(HOST, botMultiA.homeWorkspaceKey)]: 'win-bot-multi',
    [workspaceIdentityOf(HOST, botMultiB.homeWorkspaceKey)]: 'win-bot-multi',
    [workspaceIdentityOf(HOST, wsSolo.workspaceKey)]: 'win-ws-solo',
    [workspaceIdentityOf(HOST, wsMultiA.workspaceKey)]: 'win-ws-multi',
    [workspaceIdentityOf(HOST, wsMultiB.workspaceKey)]: 'win-ws-multi',
    [workspaceIdentityOf(HOST, wsInheritedInProj.workspaceKey)]: 'win-proj'
  }

  const describeClaim = (claim: WindowClaim): string | null => {
    if (claim.kind === 'bot') {
      return claim.botId
    }
    if (claim.kind === 'workspace') {
      return claim.workspaceKey.split('/').at(-1) ?? claim.workspaceKey
    }
    if (claim.kind === 'project') {
      return claim.repoId
    }
    return null
  }

  it('plans every source/target kind combination consistently', () => {
    const planFor = (item: WindowClaim, target: string | null, sourceWindowKey?: string) =>
      planWindowMoveAction(
        {
          item,
          windows: baseWindows,
          ownerByWorkspace: baseOwners,
          describeClaim
        },
        target,
        sourceWindowKey !== undefined ? { sourceWindowKey } : undefined
      )

    // Bot on Main -> new-window, claim into bot windows, refuse main/ws/proj/tab
    expect(planFor(botMain, null, MAIN_WINDOW_KEY)).toEqual({ action: 'new-window' })
    expect(planFor(botMain, MAIN_WINDOW_KEY, MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'same_window'
    })
    expect(planFor(botMain, 'win-bot-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'claim',
      targetWindowKey: 'win-bot-solo'
    })
    expect(planFor(botMain, 'win-bot-multi', MAIN_WINDOW_KEY)).toEqual({
      action: 'claim',
      targetWindowKey: 'win-bot-multi'
    })
    expect(planFor(botMain, 'win-ws-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(botMain, 'win-proj', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(botMain, 'win-tab', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })

    // Sole bot in bot window -> refuse new-window, release to Main, claim into other bot window
    expect(planFor(botSolo, null, 'win-bot-solo')).toEqual({
      action: 'refuse',
      reason: 'already_sole_claim'
    })
    expect(planFor(botSolo, MAIN_WINDOW_KEY, 'win-bot-solo')).toEqual({
      action: 'release',
      releaseWindowKey: 'win-bot-solo',
      landingWindowKey: MAIN_WINDOW_KEY
    })
    expect(planFor(botSolo, 'win-bot-multi', 'win-bot-solo')).toEqual({
      action: 'claim',
      targetWindowKey: 'win-bot-multi'
    })
    expect(planFor(botSolo, 'win-bot-solo', 'win-bot-solo')).toEqual({
      action: 'refuse',
      reason: 'same_window'
    })
    expect(planFor(botSolo, 'win-ws-solo', 'win-bot-solo')).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })

    // Multi-claim bot -> can tear off into new-window, release to Main, or claim into other bot window
    expect(planFor(botMultiA, null, 'win-bot-multi')).toEqual({ action: 'new-window' })
    expect(planFor(botMultiA, MAIN_WINDOW_KEY, 'win-bot-multi')).toEqual({
      action: 'release',
      releaseWindowKey: 'win-bot-multi',
      landingWindowKey: MAIN_WINDOW_KEY
    })
    expect(planFor(botMultiA, 'win-bot-solo', 'win-bot-multi')).toEqual({
      action: 'claim',
      targetWindowKey: 'win-bot-solo'
    })

    // Workspace on Main -> new-window, claim into workspace windows, refuse main/bot/proj/tab
    expect(planFor(wsMain, null, MAIN_WINDOW_KEY)).toEqual({ action: 'new-window' })
    expect(planFor(wsMain, 'win-ws-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'claim',
      targetWindowKey: 'win-ws-solo'
    })
    expect(planFor(wsMain, 'win-ws-multi', MAIN_WINDOW_KEY)).toEqual({
      action: 'claim',
      targetWindowKey: 'win-ws-multi'
    })
    expect(planFor(wsMain, 'win-bot-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(wsMain, 'win-proj', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(wsMain, 'win-tab', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })

    // Sole workspace -> refuse new-window, release to Main, claim into other workspace window
    expect(planFor(wsSolo, null, 'win-ws-solo')).toEqual({
      action: 'refuse',
      reason: 'already_sole_claim'
    })
    expect(planFor(wsSolo, MAIN_WINDOW_KEY, 'win-ws-solo')).toEqual({
      action: 'release',
      releaseWindowKey: 'win-ws-solo',
      landingWindowKey: MAIN_WINDOW_KEY
    })
    expect(planFor(wsSolo, 'win-ws-multi', 'win-ws-solo')).toEqual({
      action: 'claim',
      targetWindowKey: 'win-ws-multi'
    })

    // Multi-claim workspace -> can tear off, release to Main, or claim into other workspace window
    expect(planFor(wsMultiA, null, 'win-ws-multi')).toEqual({ action: 'new-window' })
    expect(planFor(wsMultiA, 'win-ws-solo', 'win-ws-multi')).toEqual({
      action: 'claim',
      targetWindowKey: 'win-ws-solo'
    })

    // Workspace owned transitively by project window -> can tear off or claim into workspace window, cannot release to Main
    expect(planFor(wsInheritedInProj, null, 'win-proj')).toEqual({ action: 'new-window' })
    expect(planFor(wsInheritedInProj, 'win-ws-solo', 'win-proj')).toEqual({
      action: 'claim',
      targetWindowKey: 'win-ws-solo'
    })
    expect(planFor(wsInheritedInProj, MAIN_WINDOW_KEY, 'win-proj')).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })

    // Project on Main vs popped-out project -> only new-window / release to Main; never claim into other secondary windows
    expect(planFor(projMain, null, MAIN_WINDOW_KEY)).toEqual({ action: 'new-window' })
    expect(planFor(projMain, 'win-ws-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(projMain, 'win-bot-solo', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(projMain, 'win-proj', MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'incompatible_target'
    })
    expect(planFor(projPopped, null, 'win-proj')).toEqual({
      action: 'refuse',
      reason: 'already_sole_claim'
    })
    expect(planFor(projPopped, MAIN_WINDOW_KEY, 'win-proj')).toEqual({
      action: 'release',
      releaseWindowKey: 'win-proj',
      landingWindowKey: MAIN_WINDOW_KEY
    })

    // Group, floating terminal, bot home as workspace, folder-group project -> unsupported_item
    expect(planFor(groupClaim(wsMain.workspaceKey), null)).toEqual({
      action: 'refuse',
      reason: 'unsupported_item'
    })
    expect(planFor(floatingClaim, 'win-ws-solo')).toEqual({
      action: 'refuse',
      reason: 'unsupported_item'
    })
    expect(planFor(wsClaim(botSolo.homeWorkspaceKey), 'win-ws-solo')).toEqual({
      action: 'refuse',
      reason: 'unsupported_item'
    })
    expect(planFor(projClaim(folderWorkspaceRepoId('g1')), null)).toEqual({
      action: 'refuse',
      reason: 'unsupported_item'
    })

    // Wrong sourceWindowKey -> not_owned_by_source
    expect(planFor(botSolo, MAIN_WINDOW_KEY, MAIN_WINDOW_KEY)).toEqual({
      action: 'refuse',
      reason: 'not_owned_by_source'
    })
  })

  it('never counts the floating terminal as a second bot, workspace, or project for tear-off eligibility or window titles', () => {
    const windowsWithFloating: readonly WindowClaims[] = [
      { windowKey: 'win-bot', claims: [botSolo, floatingClaim] },
      { windowKey: 'win-ws', claims: [wsSolo, floatingClaim] },
      { windowKey: 'win-proj', claims: [projPopped, floatingClaim] },
      { windowKey: 'win-bot-two', claims: [botMultiA, botMultiB, floatingClaim] }
    ]
    const owners: Record<string, string> = {
      [workspaceIdentityOf(HOST, botSolo.homeWorkspaceKey)]: 'win-bot',
      [workspaceIdentityOf(HOST, wsSolo.workspaceKey)]: 'win-ws',
      [workspaceIdentityOf(HOST, botMultiA.homeWorkspaceKey)]: 'win-bot-two',
      [workspaceIdentityOf(HOST, botMultiB.homeWorkspaceKey)]: 'win-bot-two'
    }

    const botResult = planWindowMoveDestinations({
      item: botSolo,
      windows: windowsWithFloating,
      ownerByWorkspace: owners,
      describeClaim
    })
    expect(botResult.canOpenInNewWindow).toBe(false)
    expect(botResult.destinations).toEqual([
      {
        kind: 'main',
        windowKey: MAIN_WINDOW_KEY,
        label: 'Main Window',
        action: 'release',
        releaseWindowKey: 'win-bot'
      },
      {
        kind: 'bot',
        windowKey: 'win-bot-two',
        label: 'bot-multi-a, bot-multi-b',
        action: 'claim'
      }
    ])

    const wsResult = planWindowMoveDestinations({
      item: wsSolo,
      windows: windowsWithFloating,
      ownerByWorkspace: owners,
      describeClaim
    })
    expect(wsResult.canOpenInNewWindow).toBe(false)

    const projResult = planWindowMoveDestinations({
      item: projPopped,
      windows: windowsWithFloating,
      ownerByWorkspace: owners,
      describeClaim
    })
    expect(projResult.canOpenInNewWindow).toBe(false)

    // 2 bots + floating terminal IS eligible to tear off (floating excluded, 2 > 1).
    const twoBotResult = planWindowMoveDestinations({
      item: botMultiA,
      windows: windowsWithFloating,
      ownerByWorkspace: owners,
      describeClaim
    })
    expect(twoBotResult.canOpenInNewWindow).toBe(true)
    expect(formatWindowClaimsTitle([botSolo, floatingClaim], describeClaim)).toBe('bot-solo')
    expect(formatWindowClaimsTitle([botMultiA, botMultiB, floatingClaim], describeClaim)).toBe(
      'bot-multi-a, bot-multi-b'
    )
    expect(formatWindowClaimsTitle([wsMultiA, wsMultiB, floatingClaim], describeClaim)).toBe(
      'ws-multi-a, ws-multi-b'
    )
    expect(formatWindowClaimsTitle([floatingClaim], () => 'Floating Terminal')).toBe(
      'Floating Terminal'
    )
    // Partial catalog miss keeps unnamed claims via per-claim fallback instead of dropping them.
    const partialLabelPlan = planWindowMoveDestinations({
      item: wsMain,
      windows: [{ windowKey: 'win-ws-partial', claims: [wsMultiA, wsMultiB] }],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, wsMultiA.workspaceKey)]: 'win-ws-partial',
        [workspaceIdentityOf(HOST, wsMultiB.workspaceKey)]: 'win-ws-partial'
      },
      describeClaim: (claim) => (claim === wsMultiA ? 'Alpha' : null),
      fallbackWindowLabel: () => 'Window 2'
    })
    expect(partialLabelPlan.destinations[0]?.label).toBe('Alpha, ws-multi-b')
    // When no claim can be described at all, fall back to the window label.
    const emptyLabelPlan = planWindowMoveDestinations({
      item: wsMain,
      windows: [{ windowKey: 'win-ws-unknown', claims: [wsMultiA, wsMultiB] }],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, wsMultiA.workspaceKey)]: 'win-ws-unknown',
        [workspaceIdentityOf(HOST, wsMultiB.workspaceKey)]: 'win-ws-unknown'
      },
      describeClaim: () => null,
      fallbackWindowLabel: () => 'Window 2'
    })
    expect(emptyLabelPlan.destinations[0]?.label).toBe('Window 2')
  })

  it('keeps Main release enabled for an offline bot while disabling/refusing claims and new-window', () => {
    const input = {
      item: botSolo,
      windows: baseWindows,
      ownerByWorkspace: baseOwners,
      availability: { available: false, allowReleaseWhenUnavailable: true },
      describeClaim
    }
    const destinations = planWindowMoveDestinations(input)
    expect(destinations.destinations).toEqual([
      {
        kind: 'main',
        windowKey: MAIN_WINDOW_KEY,
        label: 'Main Window',
        action: 'release',
        releaseWindowKey: 'win-bot-solo'
      },
      {
        kind: 'bot',
        windowKey: 'win-bot-multi',
        label: 'bot-multi-a, bot-multi-b',
        action: 'claim',
        disabled: true
      }
    ])
    expect(
      planWindowMoveAction(input, MAIN_WINDOW_KEY, { sourceWindowKey: 'win-bot-solo' })
    ).toEqual({
      action: 'release',
      releaseWindowKey: 'win-bot-solo',
      landingWindowKey: MAIN_WINDOW_KEY
    })
    expect(
      planWindowMoveAction(input, 'win-bot-multi', { sourceWindowKey: 'win-bot-solo' })
    ).toEqual({
      action: 'refuse',
      reason: 'unavailable'
    })
    expect(
      planWindowMoveAction({ ...input, item: botMain }, null, { sourceWindowKey: MAIN_WINDOW_KEY })
    ).toEqual({
      action: 'refuse',
      reason: 'unavailable'
    })
  })

  it('deduplicates workspace release parent that is also a compatible workspace window and skips non-live targets', () => {
    const childWs = wsClaim('repo-c::/tmp/child')
    const parentWs = wsClaim('repo-a::/tmp/parent')
    const otherWs = wsClaim('repo-b::/tmp/other')
    const windows: readonly WindowClaims[] = [
      { windowKey: 'win-parent', claims: [parentWs] },
      { windowKey: 'win-child', claims: [childWs], parentWindowKey: 'win-parent' },
      { windowKey: 'win-other', claims: [otherWs] },
      { windowKey: 'win-dead', claims: [wsClaim('repo-d::/tmp/dead')] }
    ]
    const owners: Record<string, string> = {
      [workspaceIdentityOf(HOST, parentWs.workspaceKey)]: 'win-parent',
      [workspaceIdentityOf(HOST, childWs.workspaceKey)]: 'win-child',
      [workspaceIdentityOf(HOST, otherWs.workspaceKey)]: 'win-other'
    }

    const result = planWindowMoveDestinations({
      item: childWs,
      windows,
      ownerByWorkspace: owners,
      releaseOwnerByWorkspace: {
        [workspaceIdentityOf(HOST, childWs.workspaceKey)]: 'win-parent'
      },
      isWindowLive: (key) => key !== 'win-dead',
      describeClaim
    })

    expect(result.destinations).toEqual([
      {
        kind: 'workspace',
        windowKey: 'win-parent',
        label: 'parent',
        action: 'release',
        releaseWindowKey: 'win-child'
      },
      {
        kind: 'workspace',
        windowKey: 'win-other',
        label: 'other',
        action: 'claim'
      }
    ])
  })

  it('hides Main for a nested bot whose release lands in an enclosing bot window, while keeping that bot window as a claim target', () => {
    const home1 = folderRow('bot-home-1')
    const worker = wt('repoA::/ws', 'repoA', { instanceId: 'iw' })
    const home2 = { ...folderRow('bot-home-2'), instanceId: 'bot-home-2' }
    const rows = [home1, worker, home2]
    const outer = fixtureBotClaim('bot-home-1')
    const nested = fixtureBotClaim('bot-home-2')

    const withOwnWindows = assignWindowClaim(
      assignWindowClaim([], 'win-bot-1', outer).windows,
      'win-bot-2',
      nested
    ).windows
    const roots = resolveWindowClaimMembershipRoots(
      {
        rows,
        folderRecordOf: folderParentsOf([[worker, 'bot-home-1']]),
        lineageById: { [home2.id]: lineageEdge(home2, worker) }
      },
      withOwnWindows
    )

    expect(resolveClaimReleaseOwner(withOwnWindows, 'win-bot-2', nested, roots)).toBe('win-bot-1')
    expect(resolveClaimReleaseOwner(withOwnWindows, 'win-bot-1', outer, roots)).toBe(
      MAIN_WINDOW_KEY
    )

    const releaseOwners = Object.fromEntries(releaseOwnersByWorkspaceOf(withOwnWindows, roots))
    const owners = ownerByWorkspaceRecord(desiredOwners(withOwnWindows, rows, roots))

    const nestedPlan = planWindowMoveDestinations({
      item: nested,
      windows: withOwnWindows,
      ownerByWorkspace: owners,
      releaseOwnerByWorkspace: releaseOwners
    })
    expect(nestedPlan.destinations.map((d) => [d.windowKey, d.action])).toEqual([
      ['win-bot-1', 'claim']
    ])
    expect(
      planWindowMoveAction(
        {
          item: nested,
          windows: withOwnWindows,
          ownerByWorkspace: owners,
          releaseOwnerByWorkspace: releaseOwners
        },
        MAIN_WINDOW_KEY,
        { sourceWindowKey: 'win-bot-2' }
      )
    ).toEqual({ action: 'refuse', reason: 'incompatible_target' })

    // Once nested falls into win-bot-1 (no direct claim), it still cannot release to Main.
    const inherited = releaseWindowClaims(withOwnWindows, 'win-bot-2', nested).windows
    const inheritedRoots = resolveWindowClaimMembershipRoots(
      {
        rows,
        folderRecordOf: folderParentsOf([[worker, 'bot-home-1']]),
        lineageById: { [home2.id]: lineageEdge(home2, worker) }
      },
      inherited
    )
    const inheritedOwners = ownerByWorkspaceRecord(desiredOwners(inherited, rows, inheritedRoots))
    expect(inheritedOwners[wsId(home2.id)]).toBe('win-bot-1')
    expect(
      planWindowMoveAction(
        {
          item: nested,
          windows: inherited,
          ownerByWorkspace: inheritedOwners,
          releaseOwnerByWorkspace: Object.fromEntries(
            releaseOwnersByWorkspaceOf(inherited, inheritedRoots)
          )
        },
        MAIN_WINDOW_KEY,
        { sourceWindowKey: 'win-bot-1' }
      )
    ).toEqual({ action: 'refuse', reason: 'incompatible_target' })
  })

  it('caps window titles at 3 names with localized overflow, shortens long names while keeping the count, and collapses tab groups', () => {
    const botClaims = Array.from({ length: 10 }, (_, index) =>
      botClaim(`bot-${index + 1}`, `folder:bot-${index + 1}`)
    )
    const names = [
      'Disk Space',
      'Release Notes',
      'Triage Bot',
      'Docs Bot',
      'Build Monitor',
      'Security Audit',
      'QA Helper',
      'Support Bot',
      'Metrics Bot',
      'Deploy Bot'
    ]
    const describe = (claim: WindowClaim): string | null =>
      claim.kind === 'bot' ? (names[Number(claim.botId.slice(4)) - 1] ?? null) : null

    // 1, 3, 4, and 10 items.
    expect(formatWindowClaimsTitle(botClaims.slice(0, 1), describe)).toBe('Disk Space')
    expect(formatWindowClaimsTitle(botClaims.slice(0, 3), describe)).toBe(
      'Disk Space, Release Notes, Triage Bot'
    )
    expect(formatWindowClaimsTitle(botClaims.slice(0, 4), describe)).toBe(
      'Disk Space, Release Notes, Triage Bot and 1 more'
    )
    expect(formatWindowClaimsTitle(botClaims, describe)).toBe(
      'Disk Space, Release Notes, Triage Bot and 7 more'
    )

    // Custom localized plural formatter applies to both full string and destination parts.
    const deOverflow = (count: number): string =>
      count === 1 ? 'und 1 weiteres' : `und ${count} weitere`
    expect(
      formatWindowClaimsTitle(botClaims.slice(0, 4), describe, { formatOverflow: deOverflow })
    ).toBe('Disk Space, Release Notes, Triage Bot und 1 weiteres')
    expect(
      formatWindowClaimsTitleParts(botClaims, describe, { formatOverflow: deOverflow })
    ).toEqual({
      names: 'Disk Space, Release Notes, Triage Bot',
      overflowCount: 7,
      overflowLabel: 'und 7 weitere'
    })

    // Very long names shorten with an ellipsis while always keeping "and N more" intact, without splitting surrogate pairs.
    const longFirst = `${'a'.repeat(54)}🤖`
    const longDescribe = (claim: WindowClaim): string | null =>
      claim.kind === 'bot' && claim.botId === 'bot-1' ? longFirst : describe(claim)
    const shortened = formatWindowClaimsTitle(botClaims.slice(0, 5), longDescribe)
    expect(shortened).toContain('…')
    expect(shortened?.endsWith(' and 2 more')).toBe(true)
    expect(shortened?.isWellFormed()).toBe(true)

    // Planner exposes structured namesLabel + overflowLabel on Move to Window destinations.
    const overflowPlan = planWindowMoveDestinations({
      item: botClaim('bot-extra', 'folder:bot-extra'),
      windows: [{ windowKey: 'win-many', claims: botClaims.slice(0, 5) }],
      ownerByWorkspace: Object.fromEntries(
        botClaims.slice(0, 5).map((claim) => [wsId(claim.homeWorkspaceKey), 'win-many'])
      ),
      describeClaim: describe
    })
    expect(overflowPlan.destinations[0]).toMatchObject({
      windowKey: 'win-many',
      label: 'Disk Space, Release Notes, Triage Bot and 2 more',
      namesLabel: 'Disk Space, Release Notes, Triage Bot',
      overflowLabel: 'and 2 more'
    })

    // Tab windows with multiple group claims of one workspace collapse to name the workspace once.
    const groupA: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: 'repo-alpha::/repo-alpha/main',
      groupId: 'grp-1'
    }
    const groupB: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: 'repo-alpha::/repo-alpha/main',
      groupId: 'grp-2'
    }
    expect(selectWindowTitleClaims([groupA, groupB])).toEqual([groupA])
    expect(formatWindowClaimsTitle([groupA, groupB], () => 'Alpha · main')).toBe('Alpha · main')

    // Shared qualified formatters for workspace and paired-host labels.
    expect(
      formatWorkspaceWindowClaimLabel({
        workspaceLabel: 'main',
        repoName: 'Alpha',
        hostLabel: null
      })
    ).toBe('Alpha · main')
    expect(
      formatWorkspaceWindowClaimLabel({
        workspaceLabel: 'main',
        repoName: 'Alpha',
        hostLabel: 'Mac Studio'
      })
    ).toBe('Alpha · main (Mac Studio)')
    expect(formatQualifiedWindowClaimLabel('Triage Bot', 'Mac Studio')).toBe(
      'Triage Bot (Mac Studio)'
    )
  })
})

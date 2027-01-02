import { expect } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import type { WorkspaceLineageEdge, WorktreeLineage } from '../worktree/lineage-types'
import type { CrossStoreLineageView } from '../worktree/lineage/cross-store-lineage-resolution'
import type { FolderLineageRecordOf } from '../worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../worktree/types'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  isNonProjectWorkspaceRow,
  resolveWorkspaceMembershipRoots,
  type WorkspaceMembershipRoots
} from './project-membership-roots'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  claimedBotHomesOf,
  hasMembershipClaim,
  isFloatingTerminalWindowClaim,
  isTabWindowClaims,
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
import { ownerOf } from './window-owner-resolution'
import { desiredOwners, expectOwners, wsId } from './window-ownership.test-fixture'

export const HOST = LOCAL_EXECUTION_HOST_ID

export const botClaim = (
  homeFolderId: string,
  botId = `bot-${homeFolderId}`,
  hostId: ExecutionHostId = HOST
): BotWindowClaim => ({
  kind: 'bot',
  hostId,
  homeWorkspaceKey: folderWorkspaceKey(homeFolderId),
  botId
})

export const groupClaim = (
  workspaceKey: string,
  groupId: string,
  hostId: ExecutionHostId = HOST
): GroupWindowClaim => ({
  kind: 'group',
  hostId,
  workspaceKey,
  groupId
})

export function folderParentsOf(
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

/** Assert one owner per bot with no workspace claim splitting a claimed home, every bot member without its own claim in its bot's window, and every tab and group in exactly one window. */
export function assertBotInvariants(params: {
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
  const workspaceClaimIdentities = new Set<WorkspaceIdentity>()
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
        expect(botWindowByHome.has(homeId)).toBe(false)
        botWindowByHome.set(homeId, entry.windowKey)
      } else if (claim.kind === 'workspace') {
        workspaceClaimIdentities.add(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
      }
    }
  }

  // No workspace claim may sit beside a bot claim on that bot's home.
  for (const homeId of botWindowByHome.keys()) {
    expect(workspaceClaimIdentities.has(homeId)).toBe(false)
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
      // Every non-archived bot member resolves to its bot window, never a project window.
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
    // Every tab/group of every layout belongs to exactly one window with no loss or duplication.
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

export function resolveAndCheck(params: {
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

/** True for a bot window's claims: one or more bot claims (claims[0] is a bot), plus at most the floating terminal. */
export function isBotWindowClaims(claims: readonly WindowClaim[]): boolean {
  const first = claims[0]
  if (first?.kind !== 'bot') {
    return false
  }
  return claims.every((claim) => claim.kind === 'bot' || isFloatingTerminalWindowClaim(claim))
}

import type { BotChatFold } from '../bots/chat-tree/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../worktree/host-qualified-identity'
import type { WindowSplitSelection } from './window-split-selection'

export const MAIN_WINDOW_KEY = 'main'
export const WINDOW_OWNERSHIP_PAYLOAD_VERSION = 1 as const

export type ClaimKind = 'project' | 'workspace' | 'group' | 'bot'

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

/** A bot window's claim on a bot's home folder workspace and every workspace rooted at it. */
export type BotWindowClaim = {
  readonly kind: 'bot'
  readonly hostId: ExecutionHostId
  readonly homeWorkspaceKey: string
  readonly botId: string
}

export type WindowClaim =
  | ProjectWindowClaim
  | WorkspaceWindowClaim
  | GroupWindowClaim
  | BotWindowClaim
export type Stage1WindowClaim = ProjectWindowClaim | WorkspaceWindowClaim

export type WindowClaims = {
  readonly windowKey: string
  /** claims[0] is the primary claim; dropping it closes the window. A tab window holds only group claims
   * of one workspace and closes when none is left. */
  readonly claims: readonly WindowClaim[]
  /** Stable monotonic display number assigned once on open (Main = 1, secondary >= 2). */
  readonly windowNumber?: number
  /** Enclosing window owning this nested window, if any. */
  readonly parentWindowKey?: string
}

/** True for the app-wide floating terminal workspace claim (ephemeral secondary claim only). */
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

export type PersistedMixedWindowClaim = {
  readonly index: number
  readonly claim: BotWindowClaim | WorkspaceWindowClaim
}

export type WindowOwnershipPayload = {
  readonly v: typeof WINDOW_OWNERSHIP_PAYLOAD_VERSION
  readonly claims: readonly WindowClaim[]
  readonly view: WindowOwnershipView
  /** Downgrade-safe storage for opposite-kind claims in a mixed sidebar window; decoded back into `claims`. */
  readonly mixedClaims?: readonly PersistedMixedWindowClaim[]
}

export type WindowOwnershipSnapshot = {
  readonly claims: readonly WindowClaims[]
  /** Sparse map of non-main workspace owners; absent means main. */
  readonly ownerByWorkspace: Readonly<Record<string, string>>
  /** Sparse: per split workspace, the tabs each tab window holds (absent with no tab window). */
  readonly splitByWorkspace?: Readonly<Record<string, readonly WorkspaceSplitWindow[]>>
  /** Sparse: per directly claimed workspace or bot home, the non-main window it lands in if only its own claim is released. */
  readonly releaseOwnerByWorkspace?: Readonly<Record<string, string>>
  /** Sparse: per workspace nested under a claimed one, the nearest such workspace or bot home. */
  readonly enclosingClaimByWorkspace?: Readonly<Record<string, WorkspaceIdentity>>
  /** Transient local old->new workspace ID pairs carried on an upgrade broadcast so renderers rekey selection before reconciling ownership. */
  readonly migratedLocalWorktreeIds?: readonly (readonly [string, string])[]
  /** Transient: the folds of each window a move just took something from, so it arrives as it was. */
  readonly foldsByWindow?: Readonly<Record<string, WindowFolds>>
}

export type WindowFolds = {
  readonly collapsedGroups: string[]
  /** Transient, for a move broadcast that reaches a new window before its initial read. */
  readonly departedWorkspaces?: readonly string[]
  /** Identifies the pending Bot folder choices main released for this move. */
  readonly botFolderHandoffId?: string
  /** A native candidate follows its move across pop-outs. Only a committed edit confirms it. */
  readonly botFolderOrigins?: readonly (readonly [
    id: string,
    transfer: string,
    candidate?: boolean
  ])[]
  /** Committed folds behind previews, used if the app exits before settlement. */
  readonly savedBotFolderFolds?: readonly (readonly [string, boolean])[]
  /** Provisional mirror values for older receivers. They may have been withdrawn since publication. */
  readonly pendingBotFolderFolds?: readonly (readonly [string, boolean])[]
  readonly botChatFolds: Record<string, BotChatFold>
}

export type WorkspaceSplitWindow = Readonly<{
  windowKey: string
  tabIds: readonly string[]
  /** Agent session entity ids drawn in this tab window's groups (independent of tab id format). */
  agentSessionIds?: readonly string[]
  /** Browser tab/page ids drawn in this tab window's groups (for snapshot-backed page owner lookup). */
  browserPageIds?: readonly string[]
  /** The workspace has a group chat open, or its layout can't be read. */
  mayHaveRoom?: true
}>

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

/** The item a workspace claim on `ws` names. */
export function workspaceClaimItem(ws: WorkspaceIdentity): ClaimItemIdentity {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same prefix and identity claimItemIdentity encodes.
  return `workspace:${ws}` as ClaimItemIdentity
}

export function claimItemIdentity(claim: WindowClaim): ClaimItemIdentity {
  let raw: string
  switch (claim.kind) {
    case 'project':
      raw = `project:${projectIdentityOf(claim.hostId, claim.repoId)}`
      break
    case 'workspace':
      return workspaceClaimItem(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
    case 'group':
      raw = `group:${encodeURIComponent(claim.hostId)}|${encodeURIComponent(claim.workspaceKey)}|${encodeURIComponent(claim.groupId)}`
      break
    case 'bot':
      raw = `bot:${workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)}`
      break
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sole constructor of ClaimItemIdentity; each kind has a distinct prefix.
  return raw as ClaimItemIdentity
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

/** True when any window holds a lineage-rooted claim (project, bot, or workspace) that uses the lineage pass. */
export function hasMembershipClaim(windows: readonly WindowClaims[]): boolean {
  for (const entry of windows) {
    for (const claim of entry.claims) {
      if (
        claim.kind === 'project' ||
        claim.kind === 'bot' ||
        (claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim))
      ) {
        return true
      }
    }
  }
  return false
}

const EMPTY_CLAIMED_BOT_HOMES: ReadonlySet<WorkspaceIdentity> = new Set()
const EMPTY_CLAIMED_WORKSPACES: ReadonlyMap<WorkspaceIdentity, WorkspaceWindowClaim> = new Map()

/** Home workspace identities claimed by bot windows; empty set when none exist. */
export function claimedBotHomesOf(
  windows: readonly WindowClaims[]
): ReadonlySet<WorkspaceIdentity> {
  let homes: Set<WorkspaceIdentity> | null = null
  for (const entry of windows) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind === 'bot') {
        homes ??= new Set()
        homes.add(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
      }
    }
  }
  return homes ?? EMPTY_CLAIMED_BOT_HOMES
}

/** Non-floating workspace claims keyed by identity for lineage-rooted workspace window membership. */
export function claimedWorkspaceClaimsOf(
  windows: readonly WindowClaims[]
): ReadonlyMap<WorkspaceIdentity, WorkspaceWindowClaim> {
  let workspaces: Map<WorkspaceIdentity, WorkspaceWindowClaim> | null = null
  for (const entry of windows) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim)) {
        workspaces ??= new Map()
        const id = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
        if (!workspaces.has(id)) {
          workspaces.set(id, claim)
        }
      }
    }
  }
  return workspaces ?? EMPTY_CLAIMED_WORKSPACES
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
    case 'bot':
      return {
        kind: 'bot',
        hostId: claim.hostId,
        homeWorkspaceKey: claim.homeWorkspaceKey,
        botId: claim.botId
      }
  }
}

/** True for any claim other than the ephemeral app-wide floating terminal. */
export function isNonFloatingWindowClaim(claim: WindowClaim): boolean {
  return !isFloatingTerminalWindowClaim(claim)
}

/** True for a secondary sidebar window's claims: bot and/or non-floating workspace claims (plus optional floating terminal). */
export function isSidebarWindowClaims(claims: readonly WindowClaim[]): boolean {
  const first = claims[0]
  if (!first) {
    return false
  }
  if (
    first.kind !== 'bot' &&
    (first.kind !== 'workspace' || isFloatingTerminalWindowClaim(first))
  ) {
    return false
  }
  return claims.every((claim) => claim.kind === 'bot' || claim.kind === 'workspace')
}

/** Persisted window kind derived from the primary non-floating claim so window-list.json stays aligned with claims[0]. */
export function persistedKindForWindowClaims(
  claims: readonly WindowClaim[]
): 'project' | 'bot' | 'workspace' | 'tab' | undefined {
  const primary = claims.find(isNonFloatingWindowClaim) ?? claims[0]
  if (!primary) {
    return undefined
  }
  return primary.kind === 'group' ? 'tab' : primary.kind
}

/** True for a tab window's claims: group claims only, all of one workspace. */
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

import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { isNonProjectWorkspaceRow, type WorkspaceMembershipRoots } from './project-membership-roots'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from './window-claims'

export type OwnershipWorkspaceRow = {
  readonly id: string
  readonly hostId?: ExecutionHostId
  readonly repoId?: string
  readonly instanceId?: string
  readonly isArchived?: boolean
}

export type WorkspaceOwnerChange = {
  readonly workspace: WorkspaceIdentity
  readonly fromWindowKey: string
  readonly toWindowKey: string
}

export type WorkspaceOwnerTransferBatch = {
  readonly fromWindowKey: string
  readonly toWindowKey: string
  readonly workspaces: readonly WorkspaceIdentity[]
}

export type WorkspaceOwnerDiff = {
  readonly changes: readonly WorkspaceOwnerChange[]
  readonly batches: readonly WorkspaceOwnerTransferBatch[]
}

export function ownerOf(
  owners: ReadonlyMap<WorkspaceIdentity, string>,
  workspace: WorkspaceIdentity
): string {
  return owners.get(workspace) ?? MAIN_WINDOW_KEY
}

export function ownerByWorkspaceRecord(
  owners: ReadonlyMap<WorkspaceIdentity, string>
): Record<string, string> {
  const record: Record<string, string> = {}
  for (const [workspace, windowKey] of owners) {
    if (windowKey !== MAIN_WINDOW_KEY) {
      record[workspace] = windowKey
    }
  }
  return record
}

/**
 * Pure ownership resolution (entries only for non-main owners):
 * 1. Matching workspace claim (when non-archived and instanceId agrees if both are known).
 * 2. Else, if non-archived workspace whose ancestor path reaches a claimed bot home (including the home itself), that bot window.
 * 3. Else, if non-archived worktree whose lineage root is a worktree in a claimed project, that project window.
 * 4. Else main (omitted).
 *
 * `workspaces` and `membershipRoots` must come from the same unfiltered rows revision (pass
 * `EMPTY_WORKSPACE_MEMBERSHIP_ROOTS` when `hasMembershipClaim(windowClaims)` is false).
 */
export function desiredOwners(
  windowClaims: readonly WindowClaims[],
  workspaces: Iterable<OwnershipWorkspaceRow>,
  membershipRoots: WorkspaceMembershipRoots
): Map<WorkspaceIdentity, string> {
  return resolveWorkspaceOwners(windowClaims, workspaces, membershipRoots, (key) => key)
}

/** Each claimed item's window, first one winning. */
export type ClaimOwnerIndex<T extends string = string> = {
  readonly workspaceClaimsByIdentity: ReadonlyMap<
    WorkspaceIdentity,
    { readonly owner: T; readonly claim: WorkspaceWindowClaim }
  >
  readonly botOwnerByHome: ReadonlyMap<WorkspaceIdentity, T>
  readonly projectOwnerByIdentity: ReadonlyMap<ProjectIdentity, T>
}

export function indexClaimOwners(windowClaims: readonly WindowClaims[]): ClaimOwnerIndex {
  return indexClaimOwnersBy(windowClaims, (key) => key)
}

function indexClaimOwnersBy<T extends string>(
  windowClaims: readonly WindowClaims[],
  keyOf: (windowKey: string, claim: WindowClaim) => T
): ClaimOwnerIndex<T> {
  const workspaceClaimsByIdentity = new Map<
    WorkspaceIdentity,
    { readonly owner: T; readonly claim: WorkspaceWindowClaim }
  >()
  const botOwnerByHome = new Map<WorkspaceIdentity, T>()
  const projectOwnerByIdentity = new Map<ProjectIdentity, T>()

  for (const entry of windowClaims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      const owner = keyOf(entry.windowKey, claim)
      if (claim.kind === 'workspace') {
        const identity = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
        if (!workspaceClaimsByIdentity.has(identity)) {
          workspaceClaimsByIdentity.set(identity, { owner, claim })
        }
      } else if (claim.kind === 'bot') {
        const homeIdentity = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
        if (!botOwnerByHome.has(homeIdentity)) {
          botOwnerByHome.set(homeIdentity, owner)
        }
      } else if (claim.kind === 'project') {
        const projectId = projectIdentityOf(claim.hostId, claim.repoId)
        if (!projectOwnerByIdentity.has(projectId)) {
          projectOwnerByIdentity.set(projectId, owner)
        }
      }
    }
  }
  return { workspaceClaimsByIdentity, botOwnerByHome, projectOwnerByIdentity }
}

/** Who holds what encloses a workspace, leaving aside its own claims and those of window `except`. */
export function ownerAbove<T extends string>(
  identity: WorkspaceIdentity,
  { workspaceClaimsByIdentity, botOwnerByHome, projectOwnerByIdentity }: ClaimOwnerIndex<T>,
  membershipRoots: WorkspaceMembershipRoots,
  options: { readonly followsProject: boolean; readonly except?: string }
): T | undefined {
  const allowed = (owner: T | undefined): T | undefined =>
    owner === options.except ? undefined : owner
  const anchor = membershipRoots.enclosingClaimAnchorByIdentity?.get(identity)
  const botHome = anchor ?? membershipRoots.botHomeByIdentity.get(identity)
  // A bot claim on the anchor itself beats any conflicting workspace claim on that home.
  const nestedOwner =
    (botHome && botHome !== identity ? allowed(botOwnerByHome.get(botHome)) : undefined) ??
    (anchor ? allowed(workspaceClaimsByIdentity.get(anchor)?.owner) : undefined)
  const project = options.followsProject && membershipRoots.projectByIdentity.get(identity)
  return (
    nestedOwner ??
    (project
      ? allowed(projectOwnerByIdentity.get(projectIdentityOf(project.hostId, project.repoId)))
      : undefined)
  )
}

export function resolveWorkspaceOwners<T extends string>(
  windowClaims: readonly WindowClaims[],
  workspaces: Iterable<OwnershipWorkspaceRow>,
  membershipRoots: WorkspaceMembershipRoots,
  keyOf: (windowKey: string, claim: WindowClaim) => T
): Map<WorkspaceIdentity, T> {
  const index = indexClaimOwnersBy(windowClaims, keyOf)
  const { workspaceClaimsByIdentity, botOwnerByHome, projectOwnerByIdentity } = index
  const desired = new Map<WorkspaceIdentity, T>()
  if (
    workspaceClaimsByIdentity.size === 0 &&
    botOwnerByHome.size === 0 &&
    projectOwnerByIdentity.size === 0
  ) {
    return desired
  }

  const seenIdentities = new Set<WorkspaceIdentity>()

  for (const row of workspaces) {
    const host = parseRoutableExecutionHostId(row.hostId)
    if (!host) {
      continue
    }
    const identity = workspaceIdentityOf(host.id, row.id)
    seenIdentities.add(identity)
    if (row.isArchived) {
      continue
    }

    // A bot's home always resolves to its bot window (never split by a workspace claim on the home).
    const directBotOwner = botOwnerByHome.get(identity)
    if (directBotOwner !== undefined) {
      desired.set(identity, directBotOwner)
      continue
    }

    const wsClaim = workspaceClaimsByIdentity.get(identity)
    if (
      wsClaim &&
      (wsClaim.claim.instanceId === undefined ||
        row.instanceId === undefined ||
        wsClaim.claim.instanceId === row.instanceId)
    ) {
      desired.set(identity, wsClaim.owner)
      continue
    }

    const followsProject = !isNonProjectWorkspaceRow(row)
    const owner = ownerAbove(identity, index, membershipRoots, { followsProject })
    if (owner !== undefined) {
      desired.set(identity, owner)
    }
  }

  // Keep claims for workspaces not present in the current listing (restore reserve, offline paired hosts, floating terminal).
  for (const [identity, { owner }] of workspaceClaimsByIdentity) {
    if (!seenIdentities.has(identity) && !botOwnerByHome.has(identity)) {
      desired.set(identity, owner)
    }
  }
  for (const [homeIdentity, owner] of botOwnerByHome) {
    if (!seenIdentities.has(homeIdentity)) {
      desired.set(homeIdentity, owner)
    }
  }

  return desired
}

/** Ordering hint for window-list persistence: the enclosing workspace, bot, or project window of a nested workspace claim, else undefined. */
export function parentWindowKeyOfClaim(
  claim: WindowClaim,
  windowClaims: readonly WindowClaims[] | ClaimOwnerIndex,
  membershipRoots: WorkspaceMembershipRoots,
  selfWindowKey?: string
): string | undefined {
  if (claim.kind !== 'workspace') {
    return undefined
  }
  return ownerAbove(
    workspaceIdentityOf(claim.hostId, claim.workspaceKey),
    'botOwnerByHome' in windowClaims ? windowClaims : indexClaimOwners(windowClaims),
    membershipRoots,
    { followsProject: true, except: selfWindowKey }
  )
}

/** Diff applied vs desired ownership into flat changes and (from, to) transfer batches for the reconciler. */
export function diffWorkspaceOwners(
  applied: ReadonlyMap<WorkspaceIdentity, string>,
  desired: ReadonlyMap<WorkspaceIdentity, string>
): WorkspaceOwnerDiff {
  const changes: WorkspaceOwnerChange[] = []

  for (const [workspace, rawFrom] of applied) {
    const fromWindowKey = rawFrom || MAIN_WINDOW_KEY
    const toWindowKey = desired.get(workspace) ?? MAIN_WINDOW_KEY
    if (fromWindowKey !== toWindowKey) {
      changes.push({ workspace, fromWindowKey, toWindowKey })
    }
  }
  for (const [workspace, rawTo] of desired) {
    if (applied.has(workspace)) {
      continue
    }
    const toWindowKey = rawTo || MAIN_WINDOW_KEY
    if (toWindowKey !== MAIN_WINDOW_KEY) {
      changes.push({ workspace, fromWindowKey: MAIN_WINDOW_KEY, toWindowKey })
    }
  }

  return { changes, batches: transferBatchesOf(changes) }
}

/** Group owner changes into one batch per source and destination window pair. */
export function transferBatchesOf(
  changes: readonly WorkspaceOwnerChange[]
): WorkspaceOwnerTransferBatch[] {
  const byEdge = new Map<
    string,
    { fromWindowKey: string; toWindowKey: string; workspaces: WorkspaceIdentity[] }
  >()
  for (const { workspace, fromWindowKey, toWindowKey } of changes) {
    const key = `${fromWindowKey}\0${toWindowKey}`
    const existing = byEdge.get(key)
    if (existing) {
      existing.workspaces.push(workspace)
    } else {
      byEdge.set(key, { fromWindowKey, toWindowKey, workspaces: [workspace] })
    }
  }
  return [...byEdge.values()]
}

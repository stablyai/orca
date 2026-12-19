import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { isNonProjectWorkspaceRow, type WorkspaceMembershipRoots } from './project-membership-roots'
import { retainMissingProjectOwners } from './project-owner-retention'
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
 *
 * When `previousOwners` is supplied, a workspace previously owned by a window that still holds a
 * project claim keeps that owner while its row is absent from the listing; archived rows still drop,
 * confirmed-gone identities drop, and the floating terminal keeps only its explicit claim.
 */
export function desiredOwners(
  windowClaims: readonly WindowClaims[],
  workspaces: Iterable<OwnershipWorkspaceRow>,
  membershipRoots: WorkspaceMembershipRoots,
  previousOwners?: ReadonlyMap<WorkspaceIdentity, string>,
  confirmedGone?: ReadonlySet<WorkspaceIdentity>
): Map<WorkspaceIdentity, string> {
  const workspaceClaimsByIdentity = new Map<
    WorkspaceIdentity,
    { readonly windowKey: string; readonly claim: WorkspaceWindowClaim }
  >()
  const botOwnerByHome = new Map<WorkspaceIdentity, string>()
  const projectOwnerByIdentity = new Map<ProjectIdentity, string>()

  for (const entry of windowClaims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind === 'workspace') {
        const identity = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
        if (!workspaceClaimsByIdentity.has(identity)) {
          workspaceClaimsByIdentity.set(identity, { windowKey: entry.windowKey, claim })
        }
      } else if (claim.kind === 'bot') {
        const homeIdentity = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
        if (!botOwnerByHome.has(homeIdentity)) {
          botOwnerByHome.set(homeIdentity, entry.windowKey)
        }
      } else if (claim.kind === 'project') {
        const projectId = projectIdentityOf(claim.hostId, claim.repoId)
        if (!projectOwnerByIdentity.has(projectId)) {
          projectOwnerByIdentity.set(projectId, entry.windowKey)
        }
      }
    }
  }

  const desired = new Map<WorkspaceIdentity, string>()
  if (
    workspaceClaimsByIdentity.size === 0 &&
    botOwnerByHome.size === 0 &&
    projectOwnerByIdentity.size === 0
  ) {
    return desired
  }

  const { projectByIdentity, botHomeByIdentity, enclosingClaimAnchorByIdentity } = membershipRoots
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

    // K1: a bot's home always resolves to its bot window (never split by a workspace claim on the home).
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
      desired.set(identity, wsClaim.windowKey)
      continue
    }

    const enclosingAnchor = enclosingClaimAnchorByIdentity?.get(identity)
    if (enclosingAnchor !== undefined) {
      // K1: a bot claim on the anchor itself beats any conflicting workspace claim on that home.
      const ancestorBotOwner = botOwnerByHome.get(enclosingAnchor)
      if (ancestorBotOwner !== undefined) {
        desired.set(identity, ancestorBotOwner)
        continue
      }
      const ancestorWsOwner = workspaceClaimsByIdentity.get(enclosingAnchor)?.windowKey
      if (ancestorWsOwner !== undefined) {
        desired.set(identity, ancestorWsOwner)
        continue
      }
    } else if (botOwnerByHome.size > 0) {
      const botHome = botHomeByIdentity.get(identity)
      const botOwner = botHome !== undefined ? botOwnerByHome.get(botHome) : undefined
      if (botOwner !== undefined) {
        desired.set(identity, botOwner)
        continue
      }
    }

    if (projectOwnerByIdentity.size === 0 || isNonProjectWorkspaceRow(row)) {
      continue
    }

    const rootProject = projectByIdentity.get(identity) ?? null
    if (!rootProject) {
      continue
    }
    const projectOwner = projectOwnerByIdentity.get(
      projectIdentityOf(rootProject.hostId, rootProject.repoId)
    )
    if (projectOwner !== undefined) {
      desired.set(identity, projectOwner)
    }
  }

  // Keep claims for workspaces not present in the current listing (restore reserve, offline paired hosts, floating terminal).
  for (const [identity, { windowKey }] of workspaceClaimsByIdentity) {
    if (!seenIdentities.has(identity) && !botOwnerByHome.has(identity)) {
      desired.set(identity, windowKey)
    }
  }
  for (const [homeIdentity, windowKey] of botOwnerByHome) {
    if (!seenIdentities.has(homeIdentity)) {
      desired.set(homeIdentity, windowKey)
    }
  }
  retainMissingProjectOwners(
    desired,
    previousOwners,
    seenIdentities,
    projectOwnerByIdentity,
    confirmedGone
  )

  return desired
}

/** Ordering hint for P4 persistence: the enclosing workspace, bot, or project window of a nested workspace claim, else undefined. */
export function parentWindowKeyOfClaim(
  claim: WindowClaim,
  windowClaims: readonly WindowClaims[],
  membershipRoots: WorkspaceMembershipRoots,
  selfWindowKey?: string
): string | undefined {
  if (claim.kind !== 'workspace') {
    return undefined
  }
  const wsIdentity = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
  const { projectByIdentity, botHomeByIdentity, enclosingClaimAnchorByIdentity } = membershipRoots

  const enclosingAnchor = enclosingClaimAnchorByIdentity?.get(wsIdentity)
  if (enclosingAnchor !== undefined) {
    let fallbackWsOwner: string | undefined
    for (const entry of windowClaims) {
      if (entry.windowKey === MAIN_WINDOW_KEY || entry.windowKey === selfWindowKey) {
        continue
      }
      for (const candidate of entry.claims) {
        if (
          candidate.kind === 'bot' &&
          workspaceIdentityOf(candidate.hostId, candidate.homeWorkspaceKey) === enclosingAnchor
        ) {
          return entry.windowKey
        }
        if (
          fallbackWsOwner === undefined &&
          candidate.kind === 'workspace' &&
          workspaceIdentityOf(candidate.hostId, candidate.workspaceKey) === enclosingAnchor
        ) {
          fallbackWsOwner = entry.windowKey
        }
      }
    }
    if (fallbackWsOwner !== undefined) {
      return fallbackWsOwner
    }
  } else {
    const targetBotHome = botHomeByIdentity.get(wsIdentity)
    if (targetBotHome !== undefined) {
      for (const entry of windowClaims) {
        if (entry.windowKey === MAIN_WINDOW_KEY || entry.windowKey === selfWindowKey) {
          continue
        }
        for (const candidate of entry.claims) {
          if (
            candidate.kind === 'bot' &&
            workspaceIdentityOf(candidate.hostId, candidate.homeWorkspaceKey) === targetBotHome
          ) {
            return entry.windowKey
          }
        }
      }
    }
  }

  const rootProject = projectByIdentity.get(wsIdentity) ?? null
  if (!rootProject) {
    return undefined
  }
  const targetProjectId = projectIdentityOf(rootProject.hostId, rootProject.repoId)
  for (const entry of windowClaims) {
    if (entry.windowKey === MAIN_WINDOW_KEY || entry.windowKey === selfWindowKey) {
      continue
    }
    for (const candidate of entry.claims) {
      if (
        candidate.kind === 'project' &&
        projectIdentityOf(candidate.hostId, candidate.repoId) === targetProjectId
      ) {
        return entry.windowKey
      }
    }
  }
  return undefined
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

  const batchMap = new Map<string, { from: string; to: string; workspaces: WorkspaceIdentity[] }>()
  for (const change of changes) {
    const key = `${change.fromWindowKey}\0${change.toWindowKey}`
    const existing = batchMap.get(key)
    if (existing) {
      existing.workspaces.push(change.workspace)
    } else {
      batchMap.set(key, {
        from: change.fromWindowKey,
        to: change.toWindowKey,
        workspaces: [change.workspace]
      })
    }
  }

  const batches: WorkspaceOwnerTransferBatch[] = []
  for (const entry of batchMap.values()) {
    batches.push({
      fromWindowKey: entry.from,
      toWindowKey: entry.to,
      workspaces: entry.workspaces
    })
  }

  return { changes, batches }
}

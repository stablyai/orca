import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { CrossStoreLineageView } from '../worktree/lineage/cross-store-lineage-resolution'
import type { FolderLineageRecordOf } from '../worktree/lineage/folder-lineage-parents'
import { resolveWorkspaceLineageParents } from '../worktree/lineage/workspace-lineage-graph'
import type { Worktree } from '../worktree/types'
import {
  assignCycleBotHomes,
  assignCycleEnclosingAnchors,
  rowWorkspaceIdentity
} from './lineage-cycle-anchors'
import {
  claimedBotHomesOf,
  claimedWorkspaceClaimsOf,
  type WindowClaims,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from './window-claims'

export type ProjectRef = {
  readonly hostId: ExecutionHostId
  readonly repoId: string
}

export type ProjectMembershipInput = {
  /** Unfiltered workspace rows across all hosts, including archived rows (which still carry lineage edges). Each row must carry a resolved hostId. */
  readonly rows: Iterable<Worktree>
  readonly lineageById?: Readonly<Record<string, WorktreeLineage>>
  readonly crossStoreLineage?: CrossStoreLineageView
  readonly folderRecordOf?: FolderLineageRecordOf<Worktree>
}

export function isNonProjectWorkspaceRow(row: {
  readonly id: string
  readonly repoId?: string
}): boolean {
  return (
    row.id === FLOATING_TERMINAL_WORKTREE_ID ||
    parseWorkspaceKey(row.id)?.type === 'folder' ||
    projectGroupIdFromRepoId(row.repoId) !== null
  )
}

/** The project a workspace row belongs to directly, or null for folders, floating terminal, or unhosted rows. */
export function projectOfWorkspaceRow(
  row: Pick<Worktree, 'id' | 'hostId'> & { readonly repoId?: string }
): ProjectRef | null {
  if (!row.repoId || isNonProjectWorkspaceRow(row)) {
    return null
  }
  const host = parseRoutableExecutionHostId(row.hostId)
  return host ? { hostId: host.id, repoId: row.repoId } : null
}

export type WorkspaceMembershipRoots = {
  readonly projectByIdentity: ReadonlyMap<WorkspaceIdentity, ProjectRef | null>
  /** Nearest claimed bot home on a workspace's ancestor path (including the home itself); sparse. */
  readonly botHomeByIdentity: ReadonlyMap<WorkspaceIdentity, WorkspaceIdentity>
  /** Nearest strict claimed ancestor (bot home or active workspace root) strictly above a workspace; sparse. */
  readonly enclosingClaimAnchorByIdentity?: ReadonlyMap<WorkspaceIdentity, WorkspaceIdentity>
}

const EMPTY_CLAIMED_IDENTITIES: ReadonlySet<WorkspaceIdentity> = new Set()

export const EMPTY_WORKSPACE_MEMBERSHIP_ROOTS: WorkspaceMembershipRoots = {
  projectByIdentity: new Map(),
  botHomeByIdentity: new Map(),
  enclosingClaimAnchorByIdentity: new Map()
}

function combineClaimedAnchors(
  claimedBotHomes: ReadonlySet<WorkspaceIdentity>,
  claimedWorkspaceAnchors: ReadonlySet<WorkspaceIdentity>
): ReadonlySet<WorkspaceIdentity> {
  if (claimedWorkspaceAnchors.size === 0) {
    return claimedBotHomes
  }
  if (claimedBotHomes.size === 0) {
    return claimedWorkspaceAnchors
  }
  const combined = new Set<WorkspaceIdentity>(claimedBotHomes)
  for (const wsId of claimedWorkspaceAnchors) {
    combined.add(wsId)
  }
  return combined
}

/** Walk the unfiltered lineage parent map in O(rows), resolving each row's topmost ancestor and nearest claimed anchors. */
export function resolveLineageMembershipFromParents<Row extends Worktree>(
  rowsByIdentity: ReadonlyMap<string, Row>,
  parentByIdentity: ReadonlyMap<string, Row>,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity> = EMPTY_CLAIMED_IDENTITIES,
  claimedWorkspaceAnchors: ReadonlySet<WorkspaceIdentity> = EMPTY_CLAIMED_IDENTITIES
): {
  readonly roots: Map<WorkspaceIdentity, Row>
  readonly botHomeByIdentity: Map<WorkspaceIdentity, WorkspaceIdentity>
  readonly enclosingClaimAnchorByIdentity: Map<WorkspaceIdentity, WorkspaceIdentity>
} {
  const trackBotHomes = claimedBotHomes.size > 0
  const claimedAnchors = combineClaimedAnchors(claimedBotHomes, claimedWorkspaceAnchors)
  const trackAnchors = claimedAnchors.size > 0
  const rootByKey = new Map<string, Row>()
  const botHomeByKey = new Map<string, WorkspaceIdentity | null>()
  const enclosingAnchorByKey = new Map<string, WorkspaceIdentity | null>()
  const roots = new Map<WorkspaceIdentity, Row>()
  const botHomeByIdentity = new Map<WorkspaceIdentity, WorkspaceIdentity>()
  const enclosingClaimAnchorByIdentity = new Map<WorkspaceIdentity, WorkspaceIdentity>()

  for (const [identity, row] of rowsByIdentity) {
    const cached = rootByKey.get(identity)
    if (cached) {
      const wsId = rowWorkspaceIdentity(row)
      if (wsId !== null) {
        roots.set(wsId, cached)
        if (trackBotHomes) {
          const botHome = botHomeByKey.get(identity) ?? null
          if (botHome !== null) {
            botHomeByIdentity.set(wsId, botHome)
          }
        }
        if (trackAnchors) {
          const anchor = enclosingAnchorByKey.get(identity) ?? null
          if (anchor !== null) {
            enclosingClaimAnchorByIdentity.set(wsId, anchor)
          }
        }
      }
      continue
    }

    const path: [string, Row][] = []
    const pathIndex = new Map<string, number>()
    let currentIdentity = identity
    let currentRow = row
    let resolvedRoot: Row | undefined
    let resolvedBotHome: WorkspaceIdentity | null = null
    let resolvedAnchorForChild: WorkspaceIdentity | null = null

    while (true) {
      const existingRoot = rootByKey.get(currentIdentity)
      if (existingRoot) {
        resolvedRoot = existingRoot
        if (trackBotHomes) {
          resolvedBotHome = botHomeByKey.get(currentIdentity) ?? null
        }
        if (trackAnchors) {
          const curWsId = rowWorkspaceIdentity(currentRow)
          resolvedAnchorForChild =
            curWsId !== null && claimedAnchors.has(curWsId)
              ? curWsId
              : (enclosingAnchorByKey.get(currentIdentity) ?? null)
        }
        break
      }
      const cycleStart = pathIndex.get(currentIdentity)
      if (cycleStart !== undefined) {
        // Defensive guard: a cyclic edge makes each node on the cycle its own root.
        for (let index = cycleStart; index < path.length; index += 1) {
          rootByKey.set(path[index][0], path[index][1])
        }
        if (trackBotHomes) {
          resolvedBotHome = assignCycleBotHomes(path, cycleStart, claimedBotHomes, botHomeByKey)
        }
        if (trackAnchors) {
          resolvedAnchorForChild = assignCycleEnclosingAnchors(
            path,
            cycleStart,
            claimedAnchors,
            enclosingAnchorByKey
          )
        }
        resolvedRoot = path[cycleStart][1]
        path.length = cycleStart
        break
      }
      pathIndex.set(currentIdentity, path.length)
      path.push([currentIdentity, currentRow])

      const parent = parentByIdentity.get(currentIdentity)
      if (!parent) {
        resolvedRoot = currentRow
        break
      }
      const parentIdentity = getWorktreeHostIdentity(parent)
      const parentRow = rowsByIdentity.get(parentIdentity)
      if (!parentRow) {
        resolvedRoot = currentRow
        break
      }
      currentIdentity = parentIdentity
      currentRow = parentRow
    }

    for (let index = path.length - 1; index >= 0; index -= 1) {
      const [visitedIdentity, visitedRow] = path[index]
      rootByKey.set(visitedIdentity, resolvedRoot)
      const wsId = trackBotHomes || trackAnchors ? rowWorkspaceIdentity(visitedRow) : null
      if (trackBotHomes) {
        if (wsId !== null && claimedBotHomes.has(wsId)) {
          resolvedBotHome = wsId
        }
        botHomeByKey.set(visitedIdentity, resolvedBotHome)
      }
      if (trackAnchors) {
        enclosingAnchorByKey.set(visitedIdentity, resolvedAnchorForChild)
        if (wsId !== null && claimedAnchors.has(wsId)) {
          resolvedAnchorForChild = wsId
        }
      }
    }

    const wsId = rowWorkspaceIdentity(row)
    if (wsId !== null) {
      roots.set(wsId, rootByKey.get(identity) ?? row)
      if (trackBotHomes) {
        const botHome = botHomeByKey.get(identity) ?? null
        if (botHome !== null) {
          botHomeByIdentity.set(wsId, botHome)
        }
      }
      if (trackAnchors) {
        const anchor = enclosingAnchorByKey.get(identity) ?? null
        if (anchor !== null) {
          enclosingClaimAnchorByIdentity.set(wsId, anchor)
        }
      }
    }
  }

  return { roots, botHomeByIdentity, enclosingClaimAnchorByIdentity }
}

/** Walk the unfiltered lineage parent map to each row's topmost ancestor in O(rows). */
export function resolveLineageRootsFromParents<Row extends Worktree>(
  rowsByIdentity: ReadonlyMap<string, Row>,
  parentByIdentity: ReadonlyMap<string, Row>
): Map<WorkspaceIdentity, Row> {
  return resolveLineageMembershipFromParents(
    rowsByIdentity,
    parentByIdentity,
    EMPTY_CLAIMED_IDENTITIES
  ).roots
}

function activeWorkspaceAnchorsForRows(
  rowsByIdentity: ReadonlyMap<string, Worktree>,
  claimedWorkspaceClaims?: ReadonlyMap<WorkspaceIdentity, WorkspaceWindowClaim>
): ReadonlySet<WorkspaceIdentity> {
  if (!claimedWorkspaceClaims || claimedWorkspaceClaims.size === 0) {
    return EMPTY_CLAIMED_IDENTITIES
  }
  const active = new Set<WorkspaceIdentity>()
  for (const row of rowsByIdentity.values()) {
    if (row.isArchived) {
      continue
    }
    const wsId = rowWorkspaceIdentity(row)
    if (wsId === null) {
      continue
    }
    const claim = claimedWorkspaceClaims.get(wsId)
    if (
      claim &&
      (claim.instanceId === undefined ||
        row.instanceId === undefined ||
        claim.instanceId === row.instanceId)
    ) {
      active.add(wsId)
    }
  }
  return active
}

/** Single O(rows) pass resolving topmost root project, claimed bot home, and strict enclosing claim anchors. */
export function resolveWorkspaceMembershipRoots(
  input: ProjectMembershipInput,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity> = EMPTY_CLAIMED_IDENTITIES,
  claimedWorkspaceClaims?: ReadonlyMap<WorkspaceIdentity, WorkspaceWindowClaim>
): WorkspaceMembershipRoots {
  const rowsByIdentity = new Map<string, Worktree>()
  for (const row of input.rows) {
    rowsByIdentity.set(getWorktreeHostIdentity(row), row)
  }
  if (rowsByIdentity.size === 0) {
    return EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  }
  const parentByIdentity = resolveWorkspaceLineageParents(
    input.lineageById ?? {},
    rowsByIdentity,
    input.crossStoreLineage,
    input.folderRecordOf
  )
  const activeWorkspaceAnchors = activeWorkspaceAnchorsForRows(
    rowsByIdentity,
    claimedWorkspaceClaims
  )
  const { roots, botHomeByIdentity, enclosingClaimAnchorByIdentity } =
    resolveLineageMembershipFromParents(
      rowsByIdentity,
      parentByIdentity,
      claimedBotHomes,
      activeWorkspaceAnchors
    )
  const projectByIdentity = new Map<WorkspaceIdentity, ProjectRef | null>()
  for (const [identity, rootRow] of roots) {
    projectByIdentity.set(identity, projectOfWorkspaceRow(rootRow))
  }
  return { projectByIdentity, botHomeByIdentity, enclosingClaimAnchorByIdentity }
}

/** Resolve lineage membership roots for all bot, workspace, and project claims in `windows`. */
export function resolveWindowClaimMembershipRoots(
  input: ProjectMembershipInput,
  windows: readonly WindowClaims[]
): WorkspaceMembershipRoots {
  return resolveWorkspaceMembershipRoots(
    input,
    claimedBotHomesOf(windows),
    claimedWorkspaceClaimsOf(windows)
  )
}

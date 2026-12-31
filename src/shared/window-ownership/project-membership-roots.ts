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
  readonly rootRowByIdentity?: ReadonlyMap<WorkspaceIdentity, Worktree>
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

/** The inputs of one walk and, in the `ByKey` maps, its answers. A row in `rootByKey` is settled. */
type LineageWalk<Row extends Worktree> = {
  readonly rowsByIdentity: ReadonlyMap<string, Row>
  readonly parentByIdentity: ReadonlyMap<string, Row>
  readonly claimedBotHomes: ReadonlySet<WorkspaceIdentity>
  /** Includes the bot homes. */
  readonly claimedAnchors: ReadonlySet<WorkspaceIdentity>
  readonly rootByKey: Map<string, Row>
  readonly botHomeByKey: Map<string, WorkspaceIdentity | null>
  readonly enclosingAnchorByKey: Map<string, WorkspaceIdentity | null>
}

/** What the rows of a path start from, taken from whatever is above them. */
type Inherited<Row extends Worktree> = {
  readonly root: Row
  readonly botHome: WorkspaceIdentity | null
  /** The nearest claimed anchor above the path. */
  readonly anchor: WorkspaceIdentity | null
}

function inheritedFromSettled<Row extends Worktree>(
  walk: LineageWalk<Row>,
  identity: string,
  row: Row,
  root: Row
): Inherited<Row> {
  if (walk.claimedAnchors.size === 0) {
    return { root, botHome: null, anchor: null }
  }
  const wsId = rowWorkspaceIdentity(row)
  return {
    root,
    botHome: walk.botHomeByKey.get(identity) ?? null,
    anchor:
      wsId !== null && walk.claimedAnchors.has(wsId)
        ? wsId
        : (walk.enclosingAnchorByKey.get(identity) ?? null)
  }
}

/** Defensive guard: a cyclic edge makes each node on the cycle its own root. Returns what the rows leading into it inherit. */
function settleCycle<Row extends Worktree>(
  walk: LineageWalk<Row>,
  path: readonly [string, Row][],
  cycleStart: number
): Inherited<Row> {
  for (const [identity, row] of path.slice(cycleStart)) {
    walk.rootByKey.set(identity, row)
  }
  const root = path[cycleStart][1]
  if (walk.claimedAnchors.size === 0) {
    return { root, botHome: null, anchor: null }
  }
  return {
    root,
    botHome: assignCycleBotHomes(path, cycleStart, walk.claimedBotHomes, walk.botHomeByKey),
    anchor: assignCycleEnclosingAnchors(
      path,
      cycleStart,
      walk.claimedAnchors,
      walk.enclosingAnchorByKey
    )
  }
}

/** Follow parents up to a settled row, a cycle or a root, settling a cycle on the way. `path` holds the rows left to settle, lowest first. */
function walkUp<Row extends Worktree>(
  walk: LineageWalk<Row>,
  startIdentity: string,
  startRow: Row
): { path: [string, Row][]; inherited: Inherited<Row> } {
  const path: [string, Row][] = []
  const pathIndex = new Map<string, number>()
  let identity = startIdentity
  let row = startRow
  while (true) {
    const settledRoot = walk.rootByKey.get(identity)
    if (settledRoot) {
      return { path, inherited: inheritedFromSettled(walk, identity, row, settledRoot) }
    }
    const cycleStart = pathIndex.get(identity)
    if (cycleStart !== undefined) {
      const inherited = settleCycle(walk, path, cycleStart)
      return { path: path.slice(0, cycleStart), inherited }
    }
    pathIndex.set(identity, path.length)
    path.push([identity, row])

    const parent = walk.parentByIdentity.get(identity)
    const parentIdentity = parent && getWorktreeHostIdentity(parent)
    const parentRow = parentIdentity && walk.rowsByIdentity.get(parentIdentity)
    if (!parentRow) {
      return { path, inherited: { root: row, botHome: null, anchor: null } }
    }
    identity = parentIdentity
    row = parentRow
  }
}

/** Settle the rows of `path` from the top down. */
function settlePath<Row extends Worktree>(
  walk: LineageWalk<Row>,
  path: readonly [string, Row][],
  { root, botHome, anchor }: Inherited<Row>
): void {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const [identity, row] = path[index]
    walk.rootByKey.set(identity, root)
    if (walk.claimedAnchors.size === 0) {
      continue
    }
    const wsId = rowWorkspaceIdentity(row)
    if (wsId !== null && walk.claimedBotHomes.has(wsId)) {
      botHome = wsId
    }
    walk.botHomeByKey.set(identity, botHome)
    walk.enclosingAnchorByKey.set(identity, anchor)
    if (wsId !== null && walk.claimedAnchors.has(wsId)) {
      anchor = wsId
    }
  }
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
  const walk: LineageWalk<Row> = {
    rowsByIdentity,
    parentByIdentity,
    claimedBotHomes,
    claimedAnchors: combineClaimedAnchors(claimedBotHomes, claimedWorkspaceAnchors),
    rootByKey: new Map(),
    botHomeByKey: new Map(),
    enclosingAnchorByKey: new Map()
  }
  const roots = new Map<WorkspaceIdentity, Row>()
  const botHomeByIdentity = new Map<WorkspaceIdentity, WorkspaceIdentity>()
  const enclosingClaimAnchorByIdentity = new Map<WorkspaceIdentity, WorkspaceIdentity>()
  for (const [identity, row] of rowsByIdentity) {
    if (!walk.rootByKey.has(identity)) {
      const { path, inherited } = walkUp(walk, identity, row)
      settlePath(walk, path, inherited)
    }
    const wsId = rowWorkspaceIdentity(row)
    if (wsId === null) {
      continue
    }
    roots.set(wsId, walk.rootByKey.get(identity) ?? row)
    const botHome = walk.botHomeByKey.get(identity)
    if (botHome) {
      botHomeByIdentity.set(wsId, botHome)
    }
    const anchor = walk.enclosingAnchorByKey.get(identity)
    if (anchor) {
      enclosingClaimAnchorByIdentity.set(wsId, anchor)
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
  return {
    rootRowByIdentity: roots,
    projectByIdentity,
    botHomeByIdentity,
    enclosingClaimAnchorByIdentity
  }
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

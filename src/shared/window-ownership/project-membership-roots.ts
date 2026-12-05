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
import { workspaceIdentityOf, type WorkspaceIdentity } from './window-claims'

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
}

const EMPTY_CLAIMED_BOT_HOMES: ReadonlySet<WorkspaceIdentity> = new Set()

export const EMPTY_WORKSPACE_MEMBERSHIP_ROOTS: WorkspaceMembershipRoots = {
  projectByIdentity: new Map(),
  botHomeByIdentity: new Map()
}

function rowWorkspaceIdentity(row: Pick<Worktree, 'id' | 'hostId'>): WorkspaceIdentity | null {
  const host = parseRoutableExecutionHostId(row.hostId)
  return host ? workspaceIdentityOf(host.id, row.id) : null
}

function assignCycleBotHomes<Row extends Worktree>(
  path: readonly [string, Row][],
  cycleStart: number,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity>,
  botHomeByKey: Map<string, WorkspaceIdentity | null>
): WorkspaceIdentity | null {
  const cycleLen = path.length - cycleStart
  let claimedOffset = -1
  for (let offset = cycleLen - 1; offset >= 0; offset -= 1) {
    const wsId = rowWorkspaceIdentity(path[cycleStart + offset][1])
    if (wsId !== null && claimedBotHomes.has(wsId)) {
      claimedOffset = offset
      break
    }
  }
  if (claimedOffset === -1) {
    for (let index = cycleStart; index < path.length; index += 1) {
      botHomeByKey.set(path[index][0], null)
    }
    return null
  }
  let currentBotHome: WorkspaceIdentity | null = rowWorkspaceIdentity(
    path[cycleStart + claimedOffset][1]
  )
  for (let step = 0; step < cycleLen; step += 1) {
    const offset = (claimedOffset - step + cycleLen) % cycleLen
    const [nodeIdentity, nodeRow] = path[cycleStart + offset]
    const wsId = rowWorkspaceIdentity(nodeRow)
    if (wsId !== null && claimedBotHomes.has(wsId)) {
      currentBotHome = wsId
    }
    botHomeByKey.set(nodeIdentity, currentBotHome)
  }
  return botHomeByKey.get(path[cycleStart][0]) ?? null
}

function resolveRootsAndBotHomesFromParents<Row extends Worktree>(
  rowsByIdentity: ReadonlyMap<string, Row>,
  parentByIdentity: ReadonlyMap<string, Row>,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity>
): {
  readonly roots: Map<WorkspaceIdentity, Row>
  readonly botHomeByIdentity: Map<WorkspaceIdentity, WorkspaceIdentity>
} {
  const trackBotHomes = claimedBotHomes.size > 0
  const rootByKey = new Map<string, Row>()
  const botHomeByKey = new Map<string, WorkspaceIdentity | null>()
  const roots = new Map<WorkspaceIdentity, Row>()
  const botHomeByIdentity = new Map<WorkspaceIdentity, WorkspaceIdentity>()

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
      }
      continue
    }

    const path: [string, Row][] = []
    const pathIndex = new Map<string, number>()
    let currentIdentity = identity
    let currentRow = row
    let resolvedRoot: Row | undefined
    let resolvedBotHome: WorkspaceIdentity | null = null

    while (true) {
      const existingRoot = rootByKey.get(currentIdentity)
      if (existingRoot) {
        resolvedRoot = existingRoot
        if (trackBotHomes) {
          resolvedBotHome = botHomeByKey.get(currentIdentity) ?? null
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
      if (trackBotHomes) {
        const wsId = rowWorkspaceIdentity(visitedRow)
        if (wsId !== null && claimedBotHomes.has(wsId)) {
          resolvedBotHome = wsId
        }
        botHomeByKey.set(visitedIdentity, resolvedBotHome)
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
    }
  }

  return { roots, botHomeByIdentity }
}

/** Walk the unfiltered lineage parent map to each row's topmost ancestor in O(rows). */
export function resolveLineageRootsFromParents<Row extends Worktree>(
  rowsByIdentity: ReadonlyMap<string, Row>,
  parentByIdentity: ReadonlyMap<string, Row>
): Map<WorkspaceIdentity, Row> {
  return resolveRootsAndBotHomesFromParents(
    rowsByIdentity,
    parentByIdentity,
    EMPTY_CLAIMED_BOT_HOMES
  ).roots
}

/** Resolve each workspace's topmost unfiltered lineage ancestor using the sidebar's lineage rules. */
export function resolveWorkspaceLineageRoots(
  input: ProjectMembershipInput
): Map<WorkspaceIdentity, Worktree> {
  const rowsByIdentity = new Map<string, Worktree>()
  for (const row of input.rows) {
    rowsByIdentity.set(getWorktreeHostIdentity(row), row)
  }
  if (rowsByIdentity.size === 0) {
    return new Map()
  }
  const parentByIdentity = resolveWorkspaceLineageParents(
    input.lineageById ?? {},
    rowsByIdentity,
    input.crossStoreLineage,
    input.folderRecordOf
  )
  return resolveLineageRootsFromParents(rowsByIdentity, parentByIdentity)
}

/** Single O(rows) pass resolving both topmost root project and nearest claimed bot home along ancestor paths. */
export function resolveWorkspaceMembershipRoots(
  input: ProjectMembershipInput,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity> = EMPTY_CLAIMED_BOT_HOMES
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
  const { roots, botHomeByIdentity } = resolveRootsAndBotHomesFromParents(
    rowsByIdentity,
    parentByIdentity,
    claimedBotHomes
  )
  const projectByIdentity = new Map<WorkspaceIdentity, ProjectRef | null>()
  for (const [identity, rootRow] of roots) {
    projectByIdentity.set(identity, projectOfWorkspaceRow(rootRow))
  }
  return { projectByIdentity, botHomeByIdentity }
}

/** Map every workspace identity to its lineage root's project, or null when rooted at a folder or floating terminal. */
export function resolveProjectMembershipRoots(
  input: ProjectMembershipInput
): Map<WorkspaceIdentity, ProjectRef | null> {
  const roots = resolveWorkspaceLineageRoots(input)
  const projectByIdentity = new Map<WorkspaceIdentity, ProjectRef | null>()
  for (const [identity, rootRow] of roots) {
    projectByIdentity.set(identity, projectOfWorkspaceRow(rootRow))
  }
  return projectByIdentity
}

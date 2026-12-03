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

/** Walk the unfiltered lineage parent map to each row's topmost ancestor in O(rows). */
export function resolveLineageRootsFromParents<Row extends Worktree>(
  rowsByIdentity: ReadonlyMap<string, Row>,
  parentByIdentity: ReadonlyMap<string, Row>
): Map<WorkspaceIdentity, Row> {
  const rootByKey = new Map<string, Row>()
  const result = new Map<WorkspaceIdentity, Row>()

  for (const [identity, row] of rowsByIdentity) {
    const cached = rootByKey.get(identity)
    if (cached) {
      const host = parseRoutableExecutionHostId(row.hostId)
      if (host) {
        result.set(workspaceIdentityOf(host.id, row.id), cached)
      }
      continue
    }

    const path: [string, Row][] = []
    const pathIndex = new Map<string, number>()
    let currentIdentity = identity
    let currentRow = row
    let resolvedRoot: Row | undefined

    while (true) {
      const existingRoot = rootByKey.get(currentIdentity)
      if (existingRoot) {
        resolvedRoot = existingRoot
        break
      }
      const cycleStart = pathIndex.get(currentIdentity)
      if (cycleStart !== undefined) {
        // Defensive guard: a cyclic edge makes each node on the cycle its own root.
        for (let index = cycleStart; index < path.length; index += 1) {
          rootByKey.set(path[index][0], path[index][1])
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

    for (const [visitedIdentity] of path) {
      rootByKey.set(visitedIdentity, resolvedRoot)
    }

    const host = parseRoutableExecutionHostId(row.hostId)
    if (host) {
      result.set(workspaceIdentityOf(host.id, row.id), rootByKey.get(identity) ?? row)
    }
  }

  return result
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

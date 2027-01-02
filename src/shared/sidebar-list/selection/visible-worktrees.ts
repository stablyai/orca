import type { WorktreeLineage } from '../../worktree/lineage-types'
import type { Worktree } from '../../worktree/types'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { createFolderParentListing } from '../../project/catalog/hidden-projects'
import { isWorktreeRetiredByRemoval } from '../../worktree/removal/removal-visibility'
import type { SidebarProjectStatusFilter } from '../sidebar-feed-extras'
import {
  filterWorkspaceRows,
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFactReader,
  type WorkspaceRowFilters
} from '../../workspace-view/workspace-row-filters'
import {
  getSidebarLineageParentsByIdentity,
  type SidebarLineageParentIdentities
} from '../lineage/worktree-lineage-projection'

export type VisibleSidebarWorktreeInputs = {
  /** Every catalog row, one per host-qualified identity. */
  rows: readonly Worktree[]
  /** Non-archived rows by host identity, the lineage ancestors a visible child may pull in. */
  ancestorByIdentity: ReadonlyMap<string, Worktree>
  /** A row's place in the frozen sort order; unranked rows go last. */
  rankOf: (worktree: Worktree) => number | undefined
  filters: WorkspaceRowFilters
  facts: WorkspaceRowFactReader<Worktree>
  worktreeLineageById: Record<string, WorktreeLineage>
  /** Parents resolved once over every visible store's complete rows; ancestor injection reuses them. */
  lineageParentIdentities?: SidebarLineageParentIdentities
  isFolderProjectAnchor?: (row: Worktree) => boolean
  filterRepoIds: readonly string[]
  injectLineageAncestors?: boolean
  preserveLineageParentOrder?: boolean
  forcedVisibleWorktreeIds?: readonly string[]
  /** Identities hidden by Hide bot workspaces; excluded from lineage ancestor injection. */
  botListedWorktreeIdentities?: ReadonlySet<string>
}

/** Run after lineage injection. Only rows removed here justify a status placeholder. */
export function applyProjectStatusFilter<T extends readonly Worktree[]>(
  rows: T,
  accepts?: SidebarProjectStatusFilter,
  forcedVisibleWorktreeIds?: readonly string[]
) {
  if (!accepts) {
    return { visibleWorktrees: rows, statusFilteredRepoIds: undefined }
  }
  const statusFilteredRepoIds = new Set<string>()
  const visibleWorktrees = rows.filter((row) => {
    if (forcedVisibleWorktreeIds?.includes(row.id) || accepts(row)) {
      return true
    }
    statusFilteredRepoIds.add(row.repoId)
    return false
  })
  return { visibleWorktrees, statusFilteredRepoIds }
}

/** The sidebar's visible worktrees, in display order, before grouping. */
export function selectVisibleSidebarWorktrees({
  rows,
  ancestorByIdentity: everyAncestorByIdentity,
  rankOf,
  filters,
  facts: projectFacts,
  worktreeLineageById,
  lineageParentIdentities,
  isFolderProjectAnchor,
  filterRepoIds,
  injectLineageAncestors,
  preserveLineageParentOrder,
  forcedVisibleWorktreeIds,
  botListedWorktreeIdentities
}: VisibleSidebarWorktreeInputs): Worktree[] {
  const rowFacts = {
    ...projectFacts,
    isArchived: (row: Worktree) => projectFacts.isArchived(row) || isWorktreeRetiredByRemoval(row)
  }
  const folderProjectIdentities = isFolderProjectAnchor
    ? shownFolderProjectIdentities(
        rows.filter(isFolderProjectAnchor),
        injectLineageAncestors === false ? filters : ancestorFilters(filters),
        rowFacts
      )
    : undefined
  const parentIdentityOf = lineageParentIdentities
    ? (identity: string) => lineageParentIdentities.get(identity)
    : folderProjectIdentities?.size
      ? sameStoreParentIdentityOf(
          getSidebarLineageParentsByIdentity(worktreeLineageById, everyAncestorByIdentity)
        )
      : undefined
  const facts = withFolderParentListing(rowFacts, parentIdentityOf, folderProjectIdentities)
  // Keep valid nonarchived ancestors despite ordinary filters so children retain their hierarchy.
  const listedFilterIds =
    filterRepoIds.length > 0
      ? filterRepoIds.filter((id) => !facts.isProjectHidden(id))
      : filterRepoIds
  const selectedRepoIds = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  // Hidden projects are no filter: neither a reveal nor a child's lineage brings their rows back;
  // only a folder workspace or a shown folder project's row above them lists them.
  const ancestorByIdentity = withoutExcludedAncestors(everyAncestorByIdentity, (_, row) =>
    facts.isInHiddenProject(row)
  )

  let all = filterWorkspaceRows(rows, filters, facts)

  if (forcedVisibleWorktreeIds && forcedVisibleWorktreeIds.length > 0) {
    const includedIds = new Set(all.map((worktree) => worktree.id))
    for (const worktreeId of forcedVisibleWorktreeIds) {
      const worktree = includedIds.has(worktreeId)
        ? undefined
        : [...ancestorByIdentity.values()].find((candidate) => candidate.id === worktreeId)
      if (worktree && !isWorktreeRetiredByRemoval(worktree)) {
        includedIds.add(worktreeId)
        all.push(worktree)
      }
    }
  }

  const lineageAncestorByIdentity = botListedWorktreeIdentities?.size
    ? withoutExcludedAncestors(ancestorByIdentity, (id) => botListedWorktreeIdentities.has(id))
    : ancestorByIdentity

  // Append unranked/new rows until the next sortEpoch. Manual placement follows the parent, even if a hidden child ranks higher.
  if (injectLineageAncestors !== false && preserveLineageParentOrder) {
    all = addVisibleLineageAncestors(
      all,
      lineageAncestorByIdentity,
      worktreeLineageById,
      selectedRepoIds,
      lineageParentIdentities
    )
  }
  all = sortWorktreesByRank(all, rankOf)

  return injectLineageAncestors === false || preserveLineageParentOrder
    ? all
    : addVisibleLineageAncestors(
        all,
        lineageAncestorByIdentity,
        worktreeLineageById,
        selectedRepoIds,
        lineageParentIdentities
      )
}

const MAX_PACKED_RANK = 0xffff

function sortWorktreesByRank(
  worktrees: Worktree[],
  rankOf: (worktree: Worktree) => number | undefined
): Worktree[] {
  const count = worktrees.length
  if (count <= 1) {
    return worktrees
  }
  if (count <= MAX_PACKED_RANK) {
    const packed = new Uint32Array(count)
    let alreadySorted = true
    let allPackable = true
    let previousRank = -1
    for (let i = 0; i < count; i += 1) {
      const raw = rankOf(worktrees[i])
      let packedRank: number
      if (raw === undefined) {
        packedRank = MAX_PACKED_RANK
      } else if (Number.isInteger(raw) && raw >= 0 && raw < MAX_PACKED_RANK) {
        packedRank = raw
      } else {
        allPackable = false
        break
      }
      packed[i] = ((packedRank << 16) | i) >>> 0
      if (packedRank < previousRank) {
        alreadySorted = false
      }
      previousRank = packedRank
    }
    if (allPackable) {
      if (alreadySorted) {
        return worktrees
      }
      packed.sort()
      const sorted: Worktree[] = []
      for (let i = 0; i < count; i += 1) {
        sorted.push(worktrees[packed[i] & 0xffff])
      }
      return sorted
    }
  }
  const ranks = new Float64Array(count)
  let alreadySorted = true
  let previousRank = -Infinity
  for (let i = 0; i < count; i += 1) {
    const rank = rankOf(worktrees[i]) ?? Infinity
    ranks[i] = rank
    if (rank < previousRank) {
      alreadySorted = false
    }
    previousRank = rank
  }
  if (alreadySorted) {
    return worktrees
  }
  const order: number[] = []
  for (let i = 0; i < count; i += 1) {
    order.push(i)
  }
  order.sort((a, b) => ranks[a] - ranks[b])
  const sorted: Worktree[] = []
  for (let i = 0; i < count; i += 1) {
    sorted.push(worktrees[order[i]])
  }
  return sorted
}

/** Lineage ancestors are injected despite ordinary filters, so only these boundaries apply to them. */
function ancestorFilters(filters: WorkspaceRowFilters): WorkspaceRowFilters {
  return {
    ...NO_WORKSPACE_ROW_FILTERS,
    filterRepoIds: filters.filterRepoIds,
    visibleHostIds: filters.visibleHostIds,
    hideWorkspacesFromOtherDevices: filters.hideWorkspacesFromOtherDevices
  }
}

/** The folder project rows the list shows; only these list a hidden project's rows below them. */
function shownFolderProjectIdentities(
  anchors: readonly Worktree[],
  filters: WorkspaceRowFilters,
  facts: WorkspaceRowFactReader<Worktree>
): ReadonlySet<string> {
  return new Set(filterWorkspaceRows(anchors, filters, facts).map(getWorktreeHostIdentity))
}

function withFolderParentListing(
  facts: WorkspaceRowFactReader<Worktree>,
  parentIdentityOf: ((identity: string) => string | undefined) | undefined,
  folderProjectIdentities: ReadonlySet<string> | undefined
): WorkspaceRowFactReader<Worktree> {
  if (!parentIdentityOf) {
    return facts
  }
  const isListedByFolderParent = createFolderParentListing(
    parentIdentityOf,
    folderProjectIdentities
  )
  return {
    ...facts,
    isInHiddenProject: (row) =>
      facts.isInHiddenProject(row) && !isListedByFolderParent(getWorktreeHostIdentity(row))
  }
}

function sameStoreParentIdentityOf(
  parentByIdentity: ReadonlyMap<string, Worktree>
): (identity: string) => string | undefined {
  return (identity) => {
    const parent = parentByIdentity.get(identity)
    return parent && getWorktreeHostIdentity(parent)
  }
}

function withoutExcludedAncestors(
  rows: ReadonlyMap<string, Worktree>,
  shouldExclude: (identity: string, worktree: Worktree) => boolean
): ReadonlyMap<string, Worktree> {
  let kept: Map<string, Worktree> | null = null
  for (const [identity, worktree] of rows) {
    if (shouldExclude(identity, worktree)) {
      kept ??= new Map(rows)
      kept.delete(identity)
    }
  }
  return kept ?? rows
}

function addVisibleLineageAncestors(
  worktrees: Worktree[],
  ancestorByIdentity: ReadonlyMap<string, Worktree>,
  lineageById: Record<string, WorktreeLineage>,
  selectedRepoIds: ReadonlySet<string> | null,
  lineageParentIdentities: SidebarLineageParentIdentities | undefined
): Worktree[] {
  const result: Worktree[] = []
  const included = new Set<string>()
  // Use the same parent for ancestor injection and nesting.
  const parentByIdentity = getSidebarLineageParentsByIdentity(
    lineageById,
    ancestorByIdentity,
    lineageParentIdentities
  )
  if (parentByIdentity.size === 0) {
    for (const worktree of worktrees) {
      if (isWorktreeRetiredByRemoval(worktree)) {
        continue
      }
      const identity = getWorktreeHostIdentity(worktree)
      if (!included.has(identity)) {
        included.add(identity)
        result.push(worktree)
      }
    }
    return result
  }

  // An older peer's loop reaches a row again before it is included.
  const visiting = new Set<string>()
  const addWithAncestors = (worktree: Worktree): void => {
    if (isWorktreeRetiredByRemoval(worktree)) {
      return
    }
    const identity = getWorktreeHostIdentity(worktree)
    if (included.has(identity)) {
      return
    }
    const parent = parentByIdentity.get(identity)
    // Repository filters are hard boundaries; ordinary filters may retain ancestors.
    if (parent && (!selectedRepoIds || selectedRepoIds.has(parent.repoId))) {
      if (visiting.has(identity)) {
        return
      }
      visiting.add(identity)
      addWithAncestors(parent)
    }
    if (!included.has(identity)) {
      included.add(identity)
      result.push(worktree)
    }
  }

  for (const worktree of worktrees) {
    addWithAncestors(worktree)
  }
  return result
}

/** Rows a Bots section lists leave their project before filtering, so muting and filter counts ignore them. */
export function withoutBotListedWorktrees<T extends Pick<Worktree, 'id' | 'hostId'>>(
  rows: readonly T[],
  botListed: ReadonlySet<string> | undefined
): readonly T[] {
  return botListed?.size ? rows.filter((row) => !botListed.has(getWorktreeHostIdentity(row))) : rows
}

/** A folder workspace a bot lists (one handed to it, say) leaves its project the same way. */
export function withoutBotListedFolderWorkspaces<
  T extends Pick<FolderWorkspace, 'id' | 'executionHostId' | 'connectionId'>
>(folders: readonly T[], botListed: ReadonlySet<string> | undefined): readonly T[] {
  return botListed?.size
    ? folders.filter((folder) => !botListed.has(getFolderWorkspaceHostIdentity(folder)))
    : folders
}

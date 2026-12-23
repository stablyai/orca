import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktreeHostId } from '../../folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../repository/repo-types'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity
} from '../../window-ownership/window-claims'
import {
  isWorkspaceOwnedByOtherWindow,
  markerWindowKeyForProject,
  type WindowOwnershipLookup
} from '../../window-ownership/window-ownership-lookup'
import type { HostSectionRow } from '../hosts/host-section-rows'
import type { GroupHeaderRow } from '../row-types'
import type { Worktree } from '../../worktree/types'

function shouldFilterForeignOwned(
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  thisWindowKey: string
): ownership is WindowOwnershipLookup {
  if (!hidePoppedOut || !ownership) {
    return false
  }
  return thisWindowKey === MAIN_WINDOW_KEY
    ? ownership.hasNonMainOwners
    : ownership.primaryClaimByWindowKey.has(thisWindowKey)
}

/** Drop worktrees owned by another window when "Hide popped-out workspaces" is on. */
export function withoutPoppedOutWorktrees<T extends Pick<Worktree, 'id'>>(
  rows: readonly T[],
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  resolveHostId: (row: T) => ExecutionHostId,
  thisWindowKey: string = MAIN_WINDOW_KEY
): readonly T[] {
  if (!shouldFilterForeignOwned(hidePoppedOut, ownership, thisWindowKey)) {
    return rows
  }
  return rows.filter(
    (row) =>
      !isWorkspaceOwnedByOtherWindow(
        ownership,
        workspaceIdentityOf(resolveHostId(row), row.id),
        thisWindowKey
      )
  )
}

/** Omit foreign-owned worktrees from the lineage-ancestor map so hidden popped-out parents cannot re-enter. */
export function withoutPoppedOutAncestorMap(
  ancestorByIdentity: ReadonlyMap<string, Worktree>,
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  resolveHostId: (row: Worktree) => ExecutionHostId,
  thisWindowKey: string = MAIN_WINDOW_KEY
): ReadonlyMap<string, Worktree> {
  if (!shouldFilterForeignOwned(hidePoppedOut, ownership, thisWindowKey)) {
    return ancestorByIdentity
  }
  let kept: Map<string, Worktree> | null = null
  for (const [identity, worktree] of ancestorByIdentity) {
    if (
      isWorkspaceOwnedByOtherWindow(
        ownership,
        workspaceIdentityOf(resolveHostId(worktree), worktree.id),
        thisWindowKey
      )
    ) {
      kept ??= new Map(ancestorByIdentity)
      kept.delete(identity)
    }
  }
  return kept ?? ancestorByIdentity
}

/** Drop folder workspaces owned by another window when "Hide popped-out workspaces" is on. */
export function withoutPoppedOutFolderWorkspaces<
  T extends Pick<FolderWorkspace, 'id' | 'executionHostId' | 'connectionId'>
>(
  folders: readonly T[],
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  thisWindowKey: string = MAIN_WINDOW_KEY
): readonly T[] {
  if (!shouldFilterForeignOwned(hidePoppedOut, ownership, thisWindowKey)) {
    return folders
  }
  return folders.filter(
    (folder) =>
      !isWorkspaceOwnedByOtherWindow(
        ownership,
        workspaceIdentityOf(
          getFolderWorkspaceWorktreeHostId(folder),
          folderWorkspaceKey(folder.id)
        ),
        thisWindowKey
      )
  )
}

/** Drop repos owned by another window as a popped-out project when "Hide popped-out workspaces" is on. */
export function withoutPoppedOutRepos<
  T extends Pick<Repo, 'id' | 'executionHostId' | 'connectionId'>
>(
  repos: readonly T[],
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  defaultHostId: ExecutionHostId,
  thisWindowKey: string = MAIN_WINDOW_KEY
): readonly T[] {
  if (!shouldFilterForeignOwned(hidePoppedOut, ownership, thisWindowKey)) {
    return repos
  }
  return repos.filter(
    (repo) =>
      markerWindowKeyForProject(
        ownership,
        getRepoExecutionHostIdOrDefault(repo, defaultHostId),
        repo.id,
        thisWindowKey
      ) === null
  )
}

/** Shared window-ownership helpers for feed planning: foreign-owned sleep exemption plus Hide popped-out filtering. */
export function createPoppedOutOwnershipFilter(
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  thisWindowKey: string = MAIN_WINDOW_KEY
) {
  const canCheckOtherOwner =
    ownership !== undefined &&
    (thisWindowKey === MAIN_WINDOW_KEY
      ? ownership.hasNonMainOwners
      : ownership.primaryClaimByWindowKey.has(thisWindowKey))
  return {
    isWorktreeForeignOwned: (worktree: Pick<Worktree, 'id'>, hostId: ExecutionHostId): boolean =>
      canCheckOtherOwner &&
      isWorkspaceOwnedByOtherWindow(
        ownership,
        workspaceIdentityOf(hostId, worktree.id),
        thisWindowKey
      ),
    filterWorktrees: <T extends Pick<Worktree, 'id'>>(
      rows: readonly T[],
      resolveHostId: (row: T) => ExecutionHostId
    ): readonly T[] =>
      withoutPoppedOutWorktrees(rows, hidePoppedOut, ownership, resolveHostId, thisWindowKey),
    filterAncestors: (
      ancestors: ReadonlyMap<string, Worktree>,
      resolveHostId: (row: Worktree) => ExecutionHostId
    ): ReadonlyMap<string, Worktree> =>
      withoutPoppedOutAncestorMap(
        ancestors,
        hidePoppedOut,
        ownership,
        resolveHostId,
        thisWindowKey
      ),
    filterFolders: <T extends Pick<FolderWorkspace, 'id' | 'executionHostId' | 'connectionId'>>(
      folders: readonly T[]
    ): readonly T[] =>
      withoutPoppedOutFolderWorkspaces(folders, hidePoppedOut, ownership, thisWindowKey),
    filterRepos: <T extends Pick<Repo, 'id' | 'executionHostId' | 'connectionId'>>(
      repos: readonly T[],
      defaultHostId: ExecutionHostId
    ): readonly T[] =>
      withoutPoppedOutRepos(repos, hidePoppedOut, ownership, defaultHostId, thisWindowKey)
  }
}

export function pruneEmptyHostHeaders(rows: HostSectionRow[]): HostSectionRow[] {
  let dropped = false
  const result: HostSectionRow[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header' && !row.collapsed) {
      const next = rows[i + 1]
      if (!next || next.type === 'host-header') {
        dropped = true
        continue
      }
    }
    result.push(row)
  }
  return dropped ? result : rows
}

/** A header's repo ids minus those whose project is open in another window. */
export function withoutPoppedOutRepoIds(
  header: GroupHeaderRow,
  foreignProjectById: ReadonlyMap<ProjectIdentity, unknown>
): GroupHeaderRow {
  if (!header.hostRepoIds) {
    return header
  }
  const hostRepoIds = [...header.hostRepoIds].map(
    ([hostId, repoIds]) =>
      [
        hostId,
        repoIds.filter((repoId) => !foreignProjectById.has(projectIdentityOf(hostId, repoId)))
      ] as const
  )
  return { ...header, hostRepoIds: new Map(hostRepoIds) }
}

import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktreeHostId } from '../../folder-workspaces/folder-workspace-worktree'
import { withoutHiddenRepos } from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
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
import type { Worktree } from '../../worktree/types'
import type { PendingCreationRef } from '../row-types'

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

/** What stands under the projects before any row filter; only this says whether one left entirely. */
export type SidebarProjectContents = {
  /** Without the ones a bot lists: those are not under their project. */
  worktrees: readonly Worktree[]
  worktreeHostIdOf: (worktree: Worktree) => ExecutionHostId
  creations: readonly PendingCreationRef[]
}

/** With "Hide popped-out workspaces" on, drop projects another window claimed, and those whose
 *  workspaces are all in other windows. */
export function withoutPoppedOutRepos<
  T extends Pick<Repo, 'id' | 'executionHostId' | 'connectionId'>
>(
  repos: readonly T[],
  readContents: () => SidebarProjectContents,
  hidePoppedOut: boolean | undefined,
  ownership: WindowOwnershipLookup | undefined,
  defaultHostId: ExecutionHostId,
  thisWindowKey: string = MAIN_WINDOW_KEY
): readonly T[] {
  if (!shouldFilterForeignOwned(hidePoppedOut, ownership, thisWindowKey)) {
    return repos
  }
  const { worktrees, worktreeHostIdOf, creations } = readContents()
  const here = new Set<ProjectIdentity>()
  const elsewhere = new Set<ProjectIdentity>()
  for (const worktree of worktrees) {
    if (!worktree.isArchived) {
      const hostId = worktreeHostIdOf(worktree)
      const identity = workspaceIdentityOf(hostId, worktree.id)
      const away = isWorkspaceOwnedByOtherWindow(ownership, identity, thisWindowKey)
      ;(away ? elsewhere : here).add(projectIdentityOf(hostId, worktree.repoId))
    }
  }
  const creating = new Set(creations.map(({ repoId }) => repoId))
  return repos.filter((repo) => {
    const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    if (markerWindowKeyForProject(ownership, hostId, repo.id, thisWindowKey) !== null) {
      return false
    }
    const project = projectIdentityOf(hostId, repo.id)
    return !elsewhere.has(project) || here.has(project) || creating.has(repo.id)
  })
}

type GroupedContents = {
  repos: readonly Repo[]
  folderWorkspaces: readonly Pick<FolderWorkspace, 'projectGroupId'>[]
}

/** Drop the project groups that hold something, all of which was popped out; empty ones stay. */
export function withoutPoppedOutProjectGroups(
  projectGroups: readonly ProjectGroup[],
  all: GroupedContents,
  shown: GroupedContents
): readonly ProjectGroup[] {
  if (all.repos === shown.repos && all.folderWorkspaces === shown.folderWorkspaces) {
    return projectGroups
  }
  const groupIdsIn = ({ repos, folderWorkspaces }: GroupedContents) => [
    ...withoutHiddenRepos(repos).map(({ projectGroupId }) => projectGroupId),
    ...folderWorkspaces.map(({ projectGroupId }) => projectGroupId)
  ]
  const filled = new Set([
    ...groupIdsIn(all),
    ...projectGroups.map(({ parentGroupId }) => parentGroupId)
  ])
  const empty = projectGroups.flatMap(({ id }) => (filled.has(id) ? [] : [id]))
  const parentIdById = new Map(projectGroups.map((group) => [group.id, group.parentGroupId]))
  const kept = new Set<string>()
  for (const start of [...groupIdsIn(shown), ...empty]) {
    for (let id = start; id && !kept.has(id); id = parentIdById.get(id)) {
      kept.add(id)
    }
  }
  return projectGroups.filter(({ id }) => kept.has(id))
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
      readContents: () => SidebarProjectContents,
      defaultHostId: ExecutionHostId
    ): readonly T[] =>
      withoutPoppedOutRepos(
        repos,
        readContents,
        hidePoppedOut,
        ownership,
        defaultHostId,
        thisWindowKey
      )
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

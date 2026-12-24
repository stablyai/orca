import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { getFolderWorkspaceWorktree } from '../../folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../worktree/types'
import type { ProjectWindowScope } from '../project-window-scope'

type SidebarArchiveState = {
  sidebarArchivedWorkspaceKeys: readonly string[]
  showArchivedWorkspaces: boolean
}

// A replacement checkout can reuse the same path and worktree ID.
function archiveKey(worktree: Worktree): string {
  return JSON.stringify([
    getWorktreeHostIdentity(worktree),
    worktree.instanceId ?? worktree.createdAt ?? 0
  ])
}

const archiveIndexes = new WeakMap<readonly string[], ReadonlySet<string>>()

export function sidebarArchiveIndex(keys: readonly string[]): ReadonlySet<string> {
  let index = archiveIndexes.get(keys)
  if (!index) {
    index = new Set(keys)
    archiveIndexes.set(keys, index)
  }
  return index
}

export function updateSidebarArchive(
  keys: readonly string[],
  worktrees: readonly Worktree[],
  archived: boolean
): string[] {
  const next = new Set(keys)
  for (const worktree of worktrees) {
    if (archived) {
      next.add(archiveKey(worktree))
    } else {
      next.delete(archiveKey(worktree))
    }
  }
  return [...next]
}

export function canArchiveInSidebar(scope?: ProjectWindowScope): boolean {
  return !scope || scope.kind === 'project'
}

export function hiddenSidebarArchive(
  state: SidebarArchiveState,
  scope?: ProjectWindowScope
): ReadonlySet<string> | undefined {
  if (
    !state.sidebarArchivedWorkspaceKeys?.length ||
    state.showArchivedWorkspaces ||
    !canArchiveInSidebar(scope)
  ) {
    return undefined
  }
  return sidebarArchiveIndex(state.sidebarArchivedWorkspaceKeys)
}

export function isSidebarArchived(worktree: Worktree, keys?: ReadonlySet<string>): boolean {
  return !!keys?.size && keys.has(archiveKey(worktree))
}

export function withoutArchivedSidebarRows<T extends Worktree | FolderWorkspace>(
  rows: T[],
  keys?: ReadonlySet<string>,
  forcedVisibleWorktreeIds?: readonly string[]
): T[]
export function withoutArchivedSidebarRows<T extends Worktree | FolderWorkspace>(
  rows: readonly T[],
  keys?: ReadonlySet<string>,
  forcedVisibleWorktreeIds?: readonly string[]
): readonly T[]
export function withoutArchivedSidebarRows<T extends Worktree | FolderWorkspace>(
  rows: readonly T[],
  keys?: ReadonlySet<string>,
  forcedVisibleWorktreeIds?: readonly string[]
): readonly T[] {
  if (!keys?.size) {
    return rows
  }
  return rows.filter((row: Worktree | FolderWorkspace) => {
    const worktree = 'folderPath' in row ? getFolderWorkspaceWorktree(row) : row
    return !isSidebarArchived(worktree, keys) || forcedVisibleWorktreeIds?.includes(worktree.id)
  })
}

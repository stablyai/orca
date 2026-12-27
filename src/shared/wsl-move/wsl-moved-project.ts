import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../worktree/id'

/**
 * A local project the WSL host now owns. Its existing chats stay on this computer, so the desktop
 * lists it read-only under its own entry; new work, terminals and edits belong to the host.
 */
export type WslMovedProjectKind = 'repo' | 'folder'

export type WslMovedProject = {
  kind: WslMovedProjectKind
  /** The local row's id; the host's row carries the same id on another host. */
  id: string
  displayName: string
  /** The local (UNC) path the project ran at before the move. */
  path: string
  distro: string
  /** Ids of its native chats kept here, whether or not a tab shows them; listed, never recorded. */
  localChatIds?: readonly string[]
}

/**
 * The moved repo whose worktree sits at its old Windows path, which only this computer uses: the
 * host's copies share the repo id but have Linux paths.
 */
export function wslMovedRepoOfLocalWorktree(
  projects: readonly WslMovedProject[] | undefined,
  workspaceKey: string
): WslMovedProject | null {
  if (!projects?.length) {
    return null
  }
  const repoId = localWindowsWorktreeRepoId(workspaceKey)
  return repoId === null
    ? null
    : (projects.find(({ kind, id }) => kind === 'repo' && id === repoId) ?? null)
}

export function localWindowsWorktreeRepoId(workspaceKey: string): string | null {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    return null
  }
  const parsed = splitWorktreeIdForFilesystem(
    scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
  )
  return parsed && isWindowsAbsolutePathLike(parsed.worktreePath) ? parsed.repoId : null
}

/** Names one move of a project, so hiding its sidebar entry does not hide a later move elsewhere. */
export function wslMovedProjectKey(
  project: Pick<WslMovedProject, 'kind' | 'id' | 'distro'>
): string {
  return `${project.distro}\u0000${project.kind}:${project.id}`
}

/** Hidden keys minus a released move's projects, so moving one again lists its entry. */
export function withoutReleasedWslMovedProjectKeys(
  hiddenKeys: readonly string[],
  released: { distro: string; repoIds: readonly string[]; folderWorkspaceIds: readonly string[] }
): string[] {
  const distro = released.distro.toLowerCase()
  const keys = new Set([
    ...released.repoIds.map((id) => wslMovedProjectKey({ kind: 'repo', id, distro })),
    ...released.folderWorkspaceIds.map((id) => wslMovedProjectKey({ kind: 'folder', id, distro }))
  ])
  // WSL matches distro names case-insensitively; the id part keeps its case.
  return hiddenKeys.filter((key) => {
    const split = key.indexOf('\u0000')
    return !keys.has(`${key.slice(0, split).toLowerCase()}${key.slice(split)}`)
  })
}

export function sameWslMovedProjects(
  left: readonly WslMovedProject[],
  right: readonly WslMovedProject[]
): boolean {
  return (
    left.length === right.length &&
    left.every((project, index) => {
      const other = right[index]
      return (
        project.kind === other.kind &&
        project.id === other.id &&
        project.displayName === other.displayName &&
        project.path === other.path &&
        project.distro === other.distro &&
        sameChatIds(project.localChatIds, other.localChatIds)
      )
    })
  )
}

function sameChatIds(left: readonly string[] = [], right: readonly string[] = []): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

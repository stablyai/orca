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
        project.distro === other.distro
      )
    })
  )
}

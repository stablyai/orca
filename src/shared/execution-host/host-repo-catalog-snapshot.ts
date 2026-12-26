import type { Repo } from '../repository/repo-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../repository/appearance/repo-badge-color'
import { isPlainRecord } from '../validation/plain-record'

/** The fields a sidebar project row needs; the host stamp is re-applied on read. */
export type HostRepoCatalogSnapshotRepo = Pick<
  Repo,
  'id' | 'path' | 'displayName' | 'badgeColor' | 'addedAt' | 'kind' | 'connectionId'
>

/** A folder workspace the host listed, by its id and its folder on the host. */
export type HostFolderWorkspaceCatalogSnapshotEntry = {
  id: string
  folderPath: string
  connectionId?: string
}

/** Who answered a saved list and when: the answering runtime, its distro's GUID then, ISO time. */
export type HostCatalogAnswerStamp = { runtimeId: string; distroId: string | null; at: string }

/** A runtime host's last answered `repo.list`, kept on the desktop for a restart that can't reach the host. */
export type HostRepoCatalogSnapshot = {
  repos: HostRepoCatalogSnapshotRepo[]
  reposAnswered?: HostCatalogAnswerStamp
  /** A WSL host's last answered `folderWorkspace.list`, once it has answered `repo.list` too. */
  folderWorkspaces?: HostFolderWorkspaceCatalogSnapshotEntry[]
  folderWorkspacesAnswered?: HostCatalogAnswerStamp
}

/** What a window knows of an unreached host's projects at startup. */
export type HostRepoCatalogSeed = Pick<HostRepoCatalogSnapshot, 'repos'> & {
  /** A paired server: the list only tells removed projects from open ones; it adds no rows. */
  openWorkspacesOnly?: true
}

function snapshotRepo(value: unknown): HostRepoCatalogSnapshotRepo | null {
  if (
    !isPlainRecord(value) ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.path !== 'string' ||
    typeof value.displayName !== 'string'
  ) {
    return null
  }
  return {
    id: value.id,
    path: value.path,
    displayName: value.displayName,
    badgeColor: typeof value.badgeColor === 'string' ? value.badgeColor : DEFAULT_REPO_BADGE_COLOR,
    addedAt: typeof value.addedAt === 'number' ? value.addedAt : 0,
    ...(value.kind === 'git' || value.kind === 'folder' ? { kind: value.kind } : {}),
    // Part of row identity: on a host's row it names that host's nested SSH target.
    ...(typeof value.connectionId === 'string' ? { connectionId: value.connectionId } : {})
  }
}

/** Null when the payload is not a whole catalog: a partial answer must not erase cached projects. */
export function hostRepoCatalogSnapshotFromRepoList(
  result: unknown
): Pick<HostRepoCatalogSnapshot, 'repos'> | null {
  if (!isPlainRecord(result) || !Array.isArray(result.repos)) {
    return null
  }
  const repos: HostRepoCatalogSnapshotRepo[] = []
  for (const entry of result.repos) {
    const repo = snapshotRepo(entry)
    if (repo) {
      repos.push(repo)
    }
  }
  return { repos }
}

/** Null when the payload is not a whole `folderWorkspace.list` answer. */
export function hostFolderWorkspacesFromList(
  result: unknown
): HostFolderWorkspaceCatalogSnapshotEntry[] | null {
  if (!isPlainRecord(result) || !Array.isArray(result.folderWorkspaces)) {
    return null
  }
  return result.folderWorkspaces.flatMap((entry) =>
    isPlainRecord(entry) &&
    typeof entry.id === 'string' &&
    entry.id &&
    typeof entry.folderPath === 'string'
      ? [
          {
            id: entry.id,
            folderPath: entry.folderPath,
            ...(typeof entry.connectionId === 'string' ? { connectionId: entry.connectionId } : {})
          }
        ]
      : []
  )
}

function answerStamp(value: unknown): HostCatalogAnswerStamp | undefined {
  return isPlainRecord(value) &&
    typeof value.runtimeId === 'string' &&
    (typeof value.distroId === 'string' || value.distroId === null) &&
    typeof value.at === 'string'
    ? { runtimeId: value.runtimeId, distroId: value.distroId, at: value.at }
    : undefined
}

/** A saved snapshot re-validated, its folder workspaces included. */
export function savedHostRepoCatalogSnapshot(value: unknown): HostRepoCatalogSnapshot | null {
  const snapshot = hostRepoCatalogSnapshotFromRepoList(value)
  if (!snapshot || !isPlainRecord(value)) {
    return snapshot
  }
  const reposAnswered = answerStamp(value.reposAnswered)
  const folderWorkspaces = hostFolderWorkspacesFromList(value)
  const folderWorkspacesAnswered = folderWorkspaces
    ? answerStamp(value.folderWorkspacesAnswered)
    : undefined
  return {
    ...snapshot,
    ...(reposAnswered ? { reposAnswered } : {}),
    ...(folderWorkspaces ? { folderWorkspaces } : {}),
    ...(folderWorkspacesAnswered ? { folderWorkspacesAnswered } : {})
  }
}

import type { Repo } from '../repository/repo-types'
import type { ProjectGroup, ProjectGroupCreatedFrom } from '../project/groups/project-group-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../repository/appearance/repo-badge-color'
import { isPlainRecord } from '../validation/plain-record'

/** The fields a sidebar project row needs; the host stamp is re-applied on read. */
export type HostRepoCatalogSnapshotRepo = Pick<
  Repo,
  | 'id'
  | 'path'
  | 'displayName'
  | 'badgeColor'
  | 'addedAt'
  | 'kind'
  | 'connectionId'
  | 'projectGroupId'
  | 'projectGroupOrder'
  | 'hiddenAt'
>

/** A folder workspace the host listed, by its id and its folder on the host. */
type HostFolderWorkspaceCatalogSnapshotEntry = {
  id: string
  folderPath: string
  connectionId?: string
}

/** Who answered a saved list and when: the answering runtime, its distro's GUID then, ISO time. */
export type HostCatalogAnswerStamp = { runtimeId: string; distroId: string | null; at: string }

/** A runtime host's last answered `repo.list`, kept on the desktop for a restart that can't reach the host. */
export type HostRepoCatalogSnapshot = {
  repos: HostRepoCatalogSnapshotRepo[]
  /** True once `repos` was recorded with `hiddenAt` intact; older snapshots stripped it. */
  reposIncludeHiddenAt?: true
  reposAnswered?: HostCatalogAnswerStamp
  /** A runtime host's last answered `projectGroup.list`, kept beside `repos` for offline starts. */
  projectGroups?: ProjectGroup[]
  projectGroupsAnswered?: HostCatalogAnswerStamp
  /** A WSL host's last answered `folderWorkspace.list`, once it has answered `repo.list` too. */
  folderWorkspaces?: HostFolderWorkspaceCatalogSnapshotEntry[]
  folderWorkspacesAnswered?: HostCatalogAnswerStamp
}

/** What a window knows of an unreached host's projects at startup. */
export type HostRepoCatalogSeed = Pick<HostRepoCatalogSnapshot, 'repos' | 'projectGroups'> & {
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
    ...(typeof value.connectionId === 'string' ? { connectionId: value.connectionId } : {}),
    ...(typeof value.projectGroupId === 'string' || value.projectGroupId === null
      ? { projectGroupId: value.projectGroupId }
      : {}),
    ...(typeof value.projectGroupOrder === 'number' && Number.isFinite(value.projectGroupOrder)
      ? { projectGroupOrder: value.projectGroupOrder }
      : {}),
    ...(typeof value.hiddenAt === 'number' && Number.isFinite(value.hiddenAt)
      ? { hiddenAt: value.hiddenAt }
      : {})
  }
}

function parseCreatedFrom(value: unknown): ProjectGroupCreatedFrom {
  switch (value) {
    case 'manual':
    case 'folder-scan':
    case 'migration':
    case 'thread-home':
      return value
    default:
      return 'manual'
  }
}

function snapshotProjectGroup(value: unknown): ProjectGroup | null {
  if (
    !isPlainRecord(value) ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.name !== 'string' ||
    (typeof value.parentPath !== 'string' && value.parentPath !== null) ||
    (typeof value.parentGroupId !== 'string' && value.parentGroupId !== null) ||
    typeof value.tabOrder !== 'number' ||
    !Number.isFinite(value.tabOrder) ||
    typeof value.isCollapsed !== 'boolean' ||
    (typeof value.color !== 'string' && value.color !== null) ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt)
  ) {
    return null
  }
  const createdFrom = parseCreatedFrom(value.createdFrom)
  return {
    id: value.id,
    name: value.name,
    parentPath: value.parentPath,
    ...(typeof value.connectionId === 'string' || value.connectionId === null
      ? { connectionId: value.connectionId }
      : {}),
    parentGroupId: value.parentGroupId,
    createdFrom,
    tabOrder: value.tabOrder,
    ...(typeof value.rootProjectOrder === 'number' && Number.isFinite(value.rootProjectOrder)
      ? { rootProjectOrder: value.rootProjectOrder }
      : {}),
    isCollapsed: value.isCollapsed,
    color: value.color,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  }
}

/** Null when the payload is not a whole `projectGroup.list` or saved `projectGroups` array. */
export function hostProjectGroupsFromList(result: unknown): ProjectGroup[] | null {
  if (!isPlainRecord(result)) {
    return null
  }
  const raw = Array.isArray(result.groups)
    ? result.groups
    : Array.isArray(result.projectGroups)
      ? result.projectGroups
      : null
  if (!raw) {
    return null
  }
  const groups: ProjectGroup[] = []
  for (const entry of raw) {
    const group = snapshotProjectGroup(entry)
    if (group) {
      groups.push(group)
    }
  }
  return groups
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
  const reposIncludeHiddenAt = value.reposIncludeHiddenAt === true
  const reposAnswered = answerStamp(value.reposAnswered)
  const projectGroups = hostProjectGroupsFromList(value)
  const projectGroupsAnswered = projectGroups ? answerStamp(value.projectGroupsAnswered) : undefined
  const folderWorkspaces = hostFolderWorkspacesFromList(value)
  const folderWorkspacesAnswered = folderWorkspaces
    ? answerStamp(value.folderWorkspacesAnswered)
    : undefined
  return {
    ...snapshot,
    ...(reposIncludeHiddenAt ? { reposIncludeHiddenAt: true as const } : {}),
    ...(reposAnswered ? { reposAnswered } : {}),
    ...(projectGroups ? { projectGroups } : {}),
    ...(projectGroupsAnswered ? { projectGroupsAnswered } : {}),
    ...(folderWorkspaces ? { folderWorkspaces } : {}),
    ...(folderWorkspacesAnswered ? { folderWorkspacesAnswered } : {})
  }
}

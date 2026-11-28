import type { ProjectGroup } from '../project/groups/project-group-types'
import { ProjectGroupSchema } from '../sidebar-list/catalog/project-section-catalog-schema'
import type { Repo } from '../repository/repo-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../repository/appearance/repo-badge-color'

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

/** Last answered sidebar catalogs; older desktops saved only a WSL host's repos. */
export type HostRepoCatalogSnapshot = {
  repos: HostRepoCatalogSnapshotRepo[]
  groups?: ProjectGroup[]
  /** Paired-server rows are presentation only. A stopped WSL host also has offline project actions. */
  sidebarOnly?: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function snapshotRepo(value: unknown): HostRepoCatalogSnapshotRepo | null {
  if (
    !isRecord(value) ||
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
    ...(typeof value.projectGroupId === 'string' || value.projectGroupId === null
      ? { projectGroupId: value.projectGroupId }
      : {}),
    ...(typeof value.projectGroupOrder === 'number' && Number.isFinite(value.projectGroupOrder)
      ? { projectGroupOrder: value.projectGroupOrder }
      : {}),
    ...(typeof value.hiddenAt === 'number' && Number.isFinite(value.hiddenAt)
      ? { hiddenAt: value.hiddenAt }
      : {}),
    // Part of row identity: on a host's row it names that host's nested SSH target.
    ...(typeof value.connectionId === 'string' ? { connectionId: value.connectionId } : {})
  }
}

/** Null when the payload is not a whole catalog: a partial answer must not erase cached projects. */
export function hostRepoCatalogSnapshotFromRepoList(
  result: unknown
): HostRepoCatalogSnapshot | null {
  if (!isRecord(result) || !Array.isArray(result.repos)) {
    return null
  }
  const repos: HostRepoCatalogSnapshotRepo[] = []
  for (const entry of result.repos) {
    const repo = snapshotRepo(entry)
    if (!repo) {
      return null
    }
    repos.push(repo)
  }
  return { repos }
}

/** Keep display fields only; paths, hook commands and owner stamps must come from the live host. */
export function hostCatalogGroupsFromList(result: unknown): ProjectGroup[] | null {
  if (!isRecord(result) || !Array.isArray(result.groups)) {
    return null
  }
  const groups: ProjectGroup[] = []
  for (const entry of result.groups) {
    const parsed = ProjectGroupSchema.safeParse(entry)
    if (!parsed.success) {
      return null
    }
    const { executionHostId: _host, ...group } = parsed.data
    groups.push({ ...group, parentPath: null })
  }
  return groups
}

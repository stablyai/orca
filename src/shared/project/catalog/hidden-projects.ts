import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostIdOrDefault,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { groupedBy } from '../../collections/grouped-by'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import { getWorktreeIdFromHostIdentity } from '../../worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'

type HiddenRepoRow = Pick<Repo, 'id' | 'kind' | 'hiddenAt' | 'connectionId' | 'executionHostId'>

/** A workspace row as the hidden-project check reads it; `hostId` is its own stamp, if any. */
export type HiddenProjectRowRef = { repoId: string; hostId?: string | null }

/** The user's own Hide project toggle. Projects lists read `isRepoHiddenFromProjects`. */
export function isRepoHidden(repo: Pick<Repo, 'hiddenAt'> | null | undefined): boolean {
  return typeof repo?.hiddenAt === 'number'
}

type HostedRepoRow = Pick<Repo, 'hiddenAt' | 'connectionId' | 'executionHostId'>

// Hosts whose projects this window reaches but never lists: a shared agent's host, whose repos load
// only for its workers' workspace pages (design G8). Set by the window that knows them.
let projectsHiddenHosts: ReadonlySet<string> = new Set()
let projectsHiddenRevision = 0

/** Moves whenever the projects-hidden hosts change; caches of hidden-project reads key on it. */
export function projectsHiddenHostsRevision(): number {
  return projectsHiddenRevision
}

export function setProjectsHiddenHosts(hostIds: ReadonlySet<ExecutionHostId>): void {
  projectsHiddenHosts = hostIds
  projectsHiddenRevision += 1
}

/** Whether `hostId` is a host whose projects are never listed here (a shared agent's host). */
export function isProjectsHiddenHost(hostId: string | null | undefined): boolean {
  return !!hostId && projectsHiddenHosts.has(hostId)
}

/** Whether a repo is on a host whose projects are never listed here; false for unstamped repos. */
export function isRepoOnProjectsHiddenHost(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  hosts: ReadonlySet<string> = projectsHiddenHosts
) {
  return hosts.size > 0 && hosts.has(getRepoExecutionHostIdOrDefault(repo, LOCAL_EXECUTION_HOST_ID))
}

/** Whether the user hid every project they have; a shared host's projects are not theirs to show. */
export function everyUserProjectHidden(repos: readonly HostedRepoRow[]): boolean {
  const managed = userManagedRepos(repos)
  return managed.length > 0 && managed.every(isRepoHidden)
}

/** The one "kept out of Projects" check: hidden by the user, or on a host whose projects aren't listed. */
export function isRepoHiddenFromProjects(repo: HostedRepoRow | null | undefined): boolean {
  return !!repo && (isRepoHidden(repo) || isRepoOnProjectsHiddenHost(repo))
}

/** The repos this user configures here: never a projects-hidden host's (its owner's to manage). */
export function userManagedRepos<R extends Pick<Repo, 'connectionId' | 'executionHostId'>>(
  repos: readonly R[],
  hosts: ReadonlySet<string> = projectsHiddenHosts
): readonly R[] {
  const onHidden = (repo: R) => isRepoOnProjectsHiddenHost(repo, hosts)
  return repos.some(onHidden) ? repos.filter((repo) => !onHidden(repo)) : repos
}

/** Hidden projects, host-qualified: hiding one host's copy leaves the others listed. */
export type HiddenProjects = {
  readonly any: boolean
  /** The row's own host copy is hidden. */
  isRowHidden: (row: HiddenProjectRowRef) => boolean
  /** Every copy of the project is hidden, so nothing of it is listed (stale filter ids). */
  isProjectHidden: (repoId: string) => boolean
  /** The row belongs to a shown copy of a plain folder project, so it lists a hidden project's rows
   * nested below it, as a folder workspace does (#64345). Absent when no such copy exists. */
  isFolderProjectAnchor?: (row: HiddenProjectRowRef) => boolean
}

export const NO_HIDDEN_PROJECTS: HiddenProjects = {
  any: false,
  isRowHidden: () => false,
  isProjectHidden: () => false
}

const cache = new WeakMap<
  readonly HiddenRepoRow[],
  { defaultHostId: ExecutionHostId; revision: number; hidden: HiddenProjects }
>()

const rowKey = (repoId: string, hostId: ExecutionHostId): string => `${hostId}\0${repoId}`

/**
 * The one "is this row's project hidden" check. Unstamped repos belong to `defaultHostId`; an
 * unstamped row belongs to its project's only copy, else to `defaultHostId`, never to whichever
 * copy a bare-id lookup happens to return.
 */
export function indexHiddenProjects(
  repos: readonly HiddenRepoRow[],
  defaultHostId: ExecutionHostId
): HiddenProjects {
  const cached = cache.get(repos)
  if (cached?.defaultHostId === defaultHostId && cached.revision === projectsHiddenRevision) {
    return cached.hidden
  }
  // A hidden host hides repos that carry no hiddenAt of their own, so only no hidden hosts allows the shortcut.
  let anyHidden = projectsHiddenHosts.size > 0
  for (let i = 0; !anyHidden && i < repos.length; i += 1) {
    if (isRepoHidden(repos[i])) {
      anyHidden = true
      break
    }
  }
  if (!anyHidden) {
    cache.set(repos, {
      defaultHostId,
      revision: projectsHiddenRevision,
      hidden: NO_HIDDEN_PROJECTS
    })
    return NO_HIDDEN_PROJECTS
  }
  const hiddenKeys = new Set<string>()
  const folderProjectKeys = new Set<string>()
  const hostsByRepoId = new Map<string, ExecutionHostId[]>()
  const listedRepoIds = new Set<string>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    const hosts = hostsByRepoId.get(repo.id)
    if (hosts) {
      hosts.push(hostId)
    } else {
      hostsByRepoId.set(repo.id, [hostId])
    }
    if (isRepoHidden(repo) || projectsHiddenHosts.has(hostId)) {
      hiddenKeys.add(rowKey(repo.id, hostId))
    } else {
      listedRepoIds.add(repo.id)
      if (repo.kind === 'folder') {
        folderProjectKeys.add(rowKey(repo.id, hostId))
      }
    }
  }
  const rowHostId = (row: HiddenProjectRowRef): ExecutionHostId => {
    const hosts = hostsByRepoId.get(row.repoId)
    return normalizeExecutionHostId(row.hostId) ?? (hosts?.length === 1 ? hosts[0] : defaultHostId)
  }
  const hidden: HiddenProjects =
    hiddenKeys.size === 0
      ? NO_HIDDEN_PROJECTS
      : {
          any: true,
          isRowHidden: (row) => hiddenKeys.has(rowKey(row.repoId, rowHostId(row))),
          isProjectHidden: (repoId) => hostsByRepoId.has(repoId) && !listedRepoIds.has(repoId),
          ...(folderProjectKeys.size > 0
            ? {
                isFolderProjectAnchor: (row: HiddenProjectRowRef) =>
                  folderProjectKeys.has(rowKey(row.repoId, rowHostId(row)))
              }
            : {})
        }
  cache.set(repos, { defaultHostId, revision: projectsHiddenRevision, hidden })
  return hidden
}

/**
 * Reads whether a row sits below a folder workspace or a shown folder project's row (one of
 * `folderProjectIdentities`), which lists it even when its own project is hidden (#43083, #64345).
 * Answers are memoized along each walked chain, so reading every row of one list is O(rows).
 */
export function createFolderParentListing(
  parentIdentityOf: (identity: string) => string | undefined,
  folderProjectIdentities?: ReadonlySet<string>
): (identity: string) => boolean {
  // null marks a row on the chain being walked; meeting one again is a cycle with no folder on it.
  const listedByIdentity = new Map<string, boolean | null>()
  const isFolderParent = (identity: string): boolean =>
    folderProjectIdentities?.has(identity) === true ||
    parseWorkspaceKey(getWorktreeIdFromHostIdentity(identity))?.type === 'folder'
  return (identity) => {
    const known = listedByIdentity.get(identity)
    if (typeof known === 'boolean') {
      return known
    }
    const chain: string[] = []
    let listed = false
    for (let current: string | undefined = identity; current !== undefined;) {
      chain.push(current)
      listedByIdentity.set(current, null)
      const parent = parentIdentityOf(current)
      if (parent !== undefined && isFolderParent(parent)) {
        listed = true
        break
      }
      const parentListed = parent === undefined ? undefined : listedByIdentity.get(parent)
      if (parentListed !== undefined) {
        listed = parentListed === true
        break
      }
      current = parent
    }
    for (const walked of chain) {
      listedByIdentity.set(walked, listed)
    }
    return listed
  }
}

/** True when at least two distinct projects are visible in the sidebar. */
export function hasMultipleVisibleProjects(
  repos: Iterable<Pick<Repo, 'id'> & HostedRepoRow>
): boolean {
  let firstId: string | null = null
  for (const repo of repos) {
    if (isRepoHiddenFromProjects(repo)) {
      continue
    }
    if (firstId === null) {
      firstId = repo.id
    } else if (repo.id !== firstId) {
      return true
    }
  }
  return false
}

/** Drops hidden rows; returns the same array when nothing is hidden so memoized readers stay stable. */
export function withoutHiddenRepos<R extends HostedRepoRow>(repos: readonly R[]): readonly R[] {
  return repos.some(isRepoHiddenFromProjects)
    ? repos.filter((repo) => !isRepoHiddenFromProjects(repo))
    : repos
}

/**
 * Drops groups whose projects are all hidden, judged over the subtree: a group with a listed project,
 * a folder workspace or a kept child stays, and so does one with no projects yet (#38214).
 */
export function withoutHiddenProjectGroups<G extends Pick<ProjectGroup, 'id' | 'parentGroupId'>>({
  projectGroups: groups,
  repos = [],
  folderWorkspaces
}: {
  projectGroups: readonly G[]
  repos?: readonly Pick<Repo, 'projectGroupId' | 'hiddenAt'>[]
  folderWorkspaces: readonly Pick<FolderWorkspace, 'projectGroupId'>[]
}): readonly G[] {
  if (groups.length === 0 || !repos.some(isRepoHidden)) {
    return groups
  }
  const listedGroupIds = new Set(folderWorkspaces.map((folder) => folder.projectGroupId))
  const hiddenGroupIds = new Set<string>()
  for (const repo of repos) {
    if (repo.projectGroupId) {
      ;(isRepoHidden(repo) ? hiddenGroupIds : listedGroupIds).add(repo.projectGroupId)
    }
  }
  const childrenById = groupedBy(groups, (group) => group.parentGroupId)
  const droppedById = new Map<string, boolean>()
  const isDropped = (group: G): boolean => {
    const known = droppedById.get(group.id)
    if (known !== undefined) {
      return known
    }
    droppedById.set(group.id, false)
    const children = childrenById.get(group.id) ?? []
    const dropped =
      !listedGroupIds.has(group.id) &&
      (hiddenGroupIds.has(group.id) || children.length > 0) &&
      children.every(isDropped)
    droppedById.set(group.id, dropped)
    return dropped
  }
  return groups.some(isDropped) ? groups.filter((group) => !isDropped(group)) : groups
}

/** Filter ids whose every copy is hidden select nothing visible; drop them rather than show an empty list. */
export function withoutHiddenFilterRepoIds(
  filterRepoIds: readonly string[],
  hidden: HiddenProjects
): readonly string[] {
  return hidden.any && filterRepoIds.some(hidden.isProjectHidden)
    ? filterRepoIds.filter((id) => !hidden.isProjectHidden(id))
    : filterRepoIds
}

/** The two row-filter facts every workspace list reads, from the one shared check. */
export function hiddenProjectRowFacts(hidden: HiddenProjects): {
  isInHiddenProject: (row: HiddenProjectRowRef) => boolean
  isProjectHidden: (repoId: string) => boolean
} {
  return { isInHiddenProject: hidden.isRowHidden, isProjectHidden: hidden.isProjectHidden }
}

/** A picker's list: hidden projects drop out, except the one already chosen, so an explicit target still shows. */
export function pickerRepos<R extends Pick<Repo, 'id'> & HostedRepoRow>(
  repos: R[],
  chosenRepoId?: string | null
): R[]
export function pickerRepos<R extends Pick<Repo, 'id'> & HostedRepoRow>(
  repos: readonly R[],
  chosenRepoId?: string | null
): readonly R[]
export function pickerRepos<R extends Pick<Repo, 'id'> & HostedRepoRow>(
  repos: readonly R[],
  chosenRepoId?: string | null
): readonly R[] {
  return repos.some(isRepoHiddenFromProjects)
    ? repos.filter((repo) => !isRepoHiddenFromProjects(repo) || repo.id === chosenRepoId)
    : repos
}

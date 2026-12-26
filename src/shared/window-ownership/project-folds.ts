import type { ExecutionHostId } from '../execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../project/host-setup/project-host-setup-projection'
import { isRepoHiddenFromProjects } from '../project/catalog/hidden-projects'
import type { ProjectGroupingSettings } from '../project/grouping/project-grouping-settings'
import type { Repo } from '../repository/repo-types'
import { getRepoHostIdentity, getRepoHostIdentityForParts } from '../repository/repo-host-identity'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../sidebar-list/sections/project-grouping-index'

export type FoldChange = 'groupBy' | readonly string[]
export type FoldTarget = { repoId: string; hostId: ExecutionHostId }
export type ProjectFold = FoldTarget & { collapsed: boolean }
export type WindowProjectFolds = { windowKey: string; folds: ProjectFold[] }

export type ProjectFoldsRequest = {
  requestId: string
  windowKey: string
  targets: FoldTarget[]
  collapsed?: boolean
}

export type ProjectFoldStates = (boolean | null)[]
export type ProjectFoldsUiApi = {
  projectFolds?: (requestId: string, keys: (string | null)[]) => Promise<boolean>
  onProjectFolds?: (read: (request: ProjectFoldsRequest) => Promise<void>) => () => void
}

/** Both the catalog owner and the window must identify the same visible heading. */
export function projectFoldKeys(
  targets: FoldTarget[],
  visibleRepos: readonly Repo[],
  { projects, setups }: ProjectHostSetupProjection,
  groupingSettings: ProjectGroupingSettings | undefined
): (string | null)[] {
  const index = buildProjectGroupingIndex({ projects, projectHostSetups: setups, groupingSettings })
  const visible = new Set(
    visibleRepos.filter((repo) => !isRepoHiddenFromProjects(repo)).map(getRepoHostIdentity)
  )
  const repoMap = new Map(visibleRepos.map((repo) => [repo.id, repo]))
  // The grouping index is keyed by repo id alone, even for registrations on different hosts.
  const ambiguous = new Set(
    setups
      .filter((setup) => index?.setupByRepoId.get(setup.repoId)?.projectId !== setup.projectId)
      .map((setup) => setup.repoId)
  )
  return targets.map(({ repoId, hostId }) =>
    !ambiguous.has(repoId) && visible.has(getRepoHostIdentityForParts(repoId, hostId))
      ? getProjectGroupingForRepo(repoId, repoMap, index).key
      : null
  )
}

import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { isRepoHidden } from '../../project/catalog/hidden-projects'
import { getDistinctProjectGroups } from '../../project/groups/project-groups'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'

const NO_HOST_IDS: readonly ExecutionHostId[] = []

/** A group's projects' hosts, nested groups' included; built in one pass on first call. */
export function createProjectGroupHostLookup(
  repos: readonly Repo[],
  projectGroups: readonly ProjectGroup[],
  defaultHostId: ExecutionHostId
): (groupId: string) => readonly ExecutionHostId[] {
  let hostIdsByGroupId: Map<string, ExecutionHostId[]> | null = null
  const build = (): Map<string, ExecutionHostId[]> => {
    // The tree walk keeps one copy of a same-id group; its parent is the one that counts.
    const parentIdById = new Map(
      getDistinctProjectGroups(projectGroups).map((group) => [group.id, group.parentGroupId])
    )
    const built = new Map<string, ExecutionHostId[]>()
    for (const repo of repos) {
      if (!repo.projectGroupId || isRepoHidden(repo)) {
        continue
      }
      const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
      // Why: an ancestor that already lists this host passed it up its own chain, so each
      // (group, host) pair is added once and cycles end.
      let groupId: string | null | undefined = repo.projectGroupId
      while (groupId) {
        const hostIds = built.get(groupId) ?? []
        if (hostIds.includes(hostId)) {
          break
        }
        hostIds.push(hostId)
        built.set(groupId, hostIds)
        groupId = parentIdById.get(groupId)
      }
    }
    return built
  }
  return (groupId) => {
    hostIdsByGroupId ??= build()
    return hostIdsByGroupId.get(groupId) ?? NO_HOST_IDS
  }
}

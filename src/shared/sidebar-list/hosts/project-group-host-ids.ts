import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { isRepoHidden } from '../../project/catalog/hidden-projects'
import { getDistinctProjectGroups } from '../../project/groups/project-groups'
import type { HostProjectGroups } from './host-project-groups'
import type { Repo } from '../../repository/repo-types'

const NO_HOST_IDS: readonly ExecutionHostId[] = []

/** A group's projects' hosts, nested groups' included; built in one pass on first call. */
export function createProjectGroupHostLookup(
  repos: readonly Repo[],
  groupIndex: HostProjectGroups,
  defaultHostId: ExecutionHostId
): (groupId: string, hostId: ExecutionHostId) => readonly ExecutionHostId[] {
  let hostIdsByGroupId: Map<string, ExecutionHostId[]> | null = null
  const build = (): Map<string, ExecutionHostId[]> => {
    // The tree walk keeps one copy of a same-id group; its parent is the one that counts.
    const parentIdById = new Map(
      getDistinctProjectGroups(groupIndex.groups).map((group) => [group.id, group.parentGroupId])
    )
    const built = new Map<string, ExecutionHostId[]>()
    for (const repo of repos) {
      if (!repo.projectGroupId || isRepoHidden(repo)) {
        continue
      }
      const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
      // Why: an ancestor that already lists this host passed it up its own chain, so each
      // (group, host) pair is added once and cycles end.
      let groupId = groupIndex.repoGroupId(repo)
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
  return (groupId, hostId) => {
    const key = groupIndex.idFor(groupId, hostId)
    hostIdsByGroupId ??= build()
    return (key && hostIdsByGroupId.get(key)) || NO_HOST_IDS
  }
}

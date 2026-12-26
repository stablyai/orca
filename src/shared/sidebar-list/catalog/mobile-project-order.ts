import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import { getEffectiveProjectGroupManualRank } from '../../project/groups/project-groups'
import type {
  MobileProjectSectionCatalog,
  MobileProjectSectionRepo
} from './mobile-project-sections-contract'
import { getLogicalRepoOrderRankById } from '../sections/project-section-order'

type Project = Pick<
  MobileProjectSectionRepo,
  | 'id'
  | 'displayName'
  | 'projectGroupId'
  | 'projectGroupOrder'
  | 'hiddenAt'
  | 'connectionId'
  | 'executionHostId'
>

export function projectOrderLists(
  catalog: Pick<MobileProjectSectionCatalog, 'projectGroups'> & { repos: readonly Project[] }
) {
  const { repos, projectGroups } = catalog
  // The paired desktop can also serve another runtime's projects. Never send those to its store.
  const owned = repos.filter((repo) => !getRepoExecutionHostId(repo).startsWith('runtime:'))
  const ids = repos.map((repo) => repo.id)
  if (!projectGroups || new Set(ids).size !== ids.length) {
    return []
  }
  const ownGroups = projectGroups.filter((g) => !getRepoExecutionHostId(g).startsWith('runtime:'))
  const groups = new Map(ownGroups.map((group) => [group.id, group]))
  if (groups.size !== ownGroups.length) {
    return []
  }
  // Fallback ranks include server slots even though those projects cannot be moved here.
  const ranks = getLogicalRepoOrderRankById(ids)
  const rank = (repo: Project) => getEffectiveProjectGroupManualRank(repo, ranks)
  const snapshots = new Map<string, string>()
  function snapshot(hostId: string): string {
    const cached = snapshots.get(hostId)
    if (cached) {
      return cached
    }
    const expected = JSON.stringify([
      hostId,
      ownGroups.length > 0,
      owned
        .filter((repo) => getRepoExecutionHostId(repo) === hostId)
        .map((repo) => [
          repo.id,
          repo.projectGroupId,
          repo.projectGroupOrder,
          repo.hiddenAt,
          ownGroups.length ? rank(repo) : null
        ]),
      ownGroups
        .filter((group) => getRepoExecutionHostId(group) === hostId)
        .map((group) => [group.id, group.parentGroupId, group.rootProjectOrder])
    ])
    snapshots.set(hostId, expected)
    return expected
  }
  const lists = new Map<string, Project[]>()
  for (const repo of owned) {
    if (repo.hiddenAt != null) {
      continue
    }
    const group = repo.projectGroupId ?? null
    if (group) {
      const parent = groups.get(group)
      if (!parent || getRepoExecutionHostId(parent) !== getRepoExecutionHostId(repo)) {
        continue
      }
    }
    const key = JSON.stringify([getRepoExecutionHostId(repo), group])
    const list = lists.get(key) ?? []
    list.push(repo)
    lists.set(key, list)
  }
  return Array.from(lists, ([key, items]) => {
    const groupId = items[0].projectGroupId ?? null
    if (ownGroups.length) {
      items.sort((a, b) => rank(a) - rank(b))
    }
    return {
      key,
      hostId: getRepoExecutionHostId(items[0]),
      expected: snapshot(getRepoExecutionHostId(items[0])),
      groupId,
      name: groupId ? groups.get(groupId)?.name : undefined,
      items,
      grouped: ownGroups.length > 0,
      rank
    }
  }).filter((list) => list.items.length > 1)
}

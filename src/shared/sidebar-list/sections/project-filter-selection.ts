import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectSectionModel,
  type ProjectSectionRepo
} from './project-section-grouping'

/** Group only the checkouts this picker can show. Without a served identity, keep its original key. */
export function groupProjectFilterRepos<R extends ProjectSectionRepo>(
  repos: readonly R[],
  model: ProjectSectionModel | null,
  fallbackKey?: (repo: R) => string
) {
  const byId = new Map(repos.map((repo) => [repo.id, repo]))
  const index = buildProjectGroupingIndex(model ?? undefined)
  const groups = new Map<string, { repo: R; checkouts: R[]; repoIds: string[] }>()
  for (const repo of repos) {
    const section = getProjectGroupingForRepo(repo.id, byId, index)
    const key = !section.projectId && fallbackKey ? fallbackKey(repo) : section.key
    let group = groups.get(key)
    if (!group) {
      const representative = section.projectId ? { ...repo, displayName: section.label } : repo
      group = { repo: representative, checkouts: [], repoIds: [] }
      groups.set(key, group)
    }
    group.checkouts.push(repo)
  }
  for (const group of groups.values()) {
    group.repoIds = [...new Set(group.checkouts.map((repo) => repo.id))]
  }
  return { byId, groups }
}

export function projectSelectionCount(
  ids: readonly string[],
  selected: ReadonlySet<string>
): number {
  return ids.reduce((total, id) => total + Number(selected.has(id)), 0)
}

/** Only an explicit selection may widen a saved single-checkout filter. */
export function changeProjectSelection(
  selected: readonly string[],
  members: readonly string[],
  add: boolean
): string[] {
  if (add) {
    return [...new Set([...selected, ...members])]
  }
  const removed = new Set(members)
  return selected.filter((id) => !removed.has(id))
}

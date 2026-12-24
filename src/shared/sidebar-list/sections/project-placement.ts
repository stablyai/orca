import { getRepoExecutionHostId, getRepoSshConnectionId } from '../../execution-host/execution-host'
import { needsProjectPlaceholder } from '../catalog/empty-project-placeholder-repos'
import { isRepoHiddenFromProjects } from '../../project/catalog/hidden-projects'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { RepoOfWorktree } from '../row-types'
import type { OrderedGroupEntry, WorktreeGroupEntry } from './worktree-group-entry'

// Keep a unified section until two registrations actually have different parents.
export function projectPlacements(
  repos: readonly Repo[],
  repoMap: ReadonlyMap<string, Repo>,
  repoOf: RepoOfWorktree
) {
  const twins = new Map<string, Repo[]>()
  for (const repo of repos) {
    const anchor = repoMap.get(repo.id)
    if (anchor && (anchor.projectGroupId ?? null) !== (repo.projectGroupId ?? null)) {
      twins.set(repo.id, [])
    }
  }
  if (!twins.size) {
    return undefined
  }
  for (const repo of repos) {
    twins.get(repo.id)?.push(repo)
  }
  function sectionKey(key: string, repo?: Repo) {
    return repo && twins.has(repo.id)
      ? `${key}::placement:${JSON.stringify([repo.id, repo.projectGroupId ?? null])}`
      : key
  }
  function split(
    groups: OrderedGroupEntry[],
    roots: ReadonlyMap<string, Worktree>,
    visible: readonly Repo[],
    placeholders: ReadonlySet<string>,
    notices: readonly Repo[],
    pending: ReadonlyMap<string, unknown>
  ) {
    const allowed = new Set(visible)
    const noticeOwners = new Map<string, Repo[]>()
    for (const notice of notices) {
      const owner = twins.has(notice.id)
        ? twins.get(notice.id)?.find((row) => sameRegistration(row, notice))
        : repoMap.get(notice.id)
      if (owner) {
        const list = noticeOwners.get(owner.id) ?? []
        list.push(owner)
        noticeOwners.set(owner.id, list)
      }
    }
    const result: OrderedGroupEntry[] = []
    for (const entry of groups) {
      const [key, group] = entry
      if (![...group.repoIds].some((id) => twins.has(id))) {
        result.push(entry)
        continue
      }
      const parts = new Map<string, WorktreeGroupEntry>()
      function part(repo: Repo) {
        const id = sectionKey(key, repo)
        let section = parts.get(id)
        if (!section) {
          section = {
            label: twins.has(repo.id) ? repo.displayName : group.label,
            repo,
            items: [],
            repoIds: new Set(),
            registrations: []
          }
          parts.set(id, section)
        }
        section.repoIds.add(repo.id)
        return section
      }
      for (const id of group.repoIds) {
        const anchor = repoMap.get(id)
        for (const repo of twins.get(id) ?? (anchor ? [anchor] : [])) {
          if (
            (needsProjectPlaceholder(placeholders, repo) &&
              allowed.has(repo) &&
              !isRepoHiddenFromProjects(repo)) ||
            (pending.has(id) && repo === anchor)
          ) {
            part(repo)
          }
        }
        for (const owner of noticeOwners.get(id) ?? []) {
          part(owner)
        }
      }
      for (const item of group.items) {
        const root = roots.get(getWorktreeHostIdentity(item)) ?? item
        const repo = repoOf(root) ?? group.repo
        if (repo) {
          part(repo).items.push(item)
        }
      }
      for (const id of group.repoIds) {
        const anchor = repoMap.get(id)
        for (const repo of twins.get(id) ?? (anchor ? [anchor] : [])) {
          parts.get(sectionKey(key, repo))?.registrations?.push(repo)
        }
      }
      // Lineage can display another project's children here. Rank by ownership.
      if (group.activityItems && group.activityItems !== group.items) {
        const activity = new Map<string, Worktree[]>()
        for (const item of group.activityItems) {
          const keyForOwner = sectionKey(key, repoOf(item) ?? group.repo)
          const items = activity.get(keyForOwner) ?? []
          items.push(item)
          activity.set(keyForOwner, items)
        }
        for (const [id, section] of parts) {
          section.activityItems = activity.get(id) ?? []
        }
      }
      for (const pair of parts) {
        result.push(pair)
      }
    }
    return result
  }
  return { sectionKey, split }
}

function sameRegistration(a: Repo, b: Repo) {
  return (
    a.id === b.id &&
    getRepoExecutionHostId(a) === getRepoExecutionHostId(b) &&
    getRepoSshConnectionId(a) === getRepoSshConnectionId(b)
  )
}

export function sectionOwnsRegistration(
  group: WorktreeGroupEntry,
  repo: Repo | undefined
): boolean {
  return (
    !group.registrations ||
    (!!repo && group.registrations.some((row) => sameRegistration(row, repo)))
  )
}

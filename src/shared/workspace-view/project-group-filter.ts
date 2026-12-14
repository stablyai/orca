import { getDistinctProjectGroups } from '../project/groups/project-groups'
import type { ProjectGroup } from '../project/groups/project-group-types'
import { compareCodePoints, compareSidebarText } from '../sidebar-list/sorting/text-order'

/** Stored in `filterProjectGroupIds` for projects that belong to no group. Group ids are UUIDs. */
export const UNGROUPED_PROJECT_GROUP_FILTER_ID = 'ungrouped'

export type ProjectGroupFilterRow = {
  id: string
  name: string
  depth: number
}

/** Empty means every group. `undefined` is an older host that did not say, and the row stays. */
export function rowMatchesProjectGroupFilter(
  projectGroupId: string | null | undefined,
  selectedIds: readonly string[]
): boolean {
  if (selectedIds.length === 0 || projectGroupId === undefined) {
    return true
  }
  return selectedIds.includes(projectGroupId ?? UNGROUPED_PROJECT_GROUP_FILTER_ID)
}

/** Selected groups plus the ancestors a nested match still needs as headers. */
export function filterProjectGroupsForGroupFilter<
  Group extends Pick<ProjectGroup, 'id' | 'parentGroupId'>
>(groups: readonly Group[], selectedIds: readonly string[]): readonly Group[] {
  if (selectedIds.length === 0) {
    return groups
  }
  const byId = new Map(groups.map((group) => [group.id, group]))
  const keep = new Set<string>()
  for (const id of selectedIds) {
    if (id === UNGROUPED_PROJECT_GROUP_FILTER_ID || !byId.has(id)) {
      continue
    }
    let current = byId.get(id)
    const seen = new Set<string>()
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      keep.add(current.id)
      current = current.parentGroupId ? byId.get(current.parentGroupId) : undefined
    }
  }
  if (keep.size === groups.length) {
    return groups
  }
  return groups.filter((group) => keep.has(group.id))
}

/** Projects in a selected group. Known catalog rows that omit membership are ungrouped. */
export function filterReposForGroupFilter<Repo extends { projectGroupId?: string | null }>(
  repos: readonly Repo[],
  selectedIds: readonly string[]
): readonly Repo[] {
  if (selectedIds.length === 0) {
    return repos
  }
  const filtered = repos.filter((repo) =>
    // Desktop and feed catalogs only pass known registrations; omitted means ungrouped.
    rowMatchesProjectGroupFilter(repo.projectGroupId ?? null, selectedIds)
  )
  return filtered.length === repos.length ? repos : filtered
}

export function filterFolderWorkspacesForGroupFilter<Workspace extends { projectGroupId: string }>(
  workspaces: readonly Workspace[],
  selectedIds: readonly string[]
): readonly Workspace[] {
  if (selectedIds.length === 0) {
    return workspaces
  }
  const selected = new Set(selectedIds)
  const filtered = workspaces.filter((workspace) => selected.has(workspace.projectGroupId))
  return filtered.length === workspaces.length ? workspaces : filtered
}

/** Known selected groups. A selection of only stale ids still counts as one so it can be cleared. */
export function countSelectedProjectGroups(
  selectedIds: readonly string[] | undefined,
  knownGroupIds: readonly string[]
): number {
  // Older mobile caches omit the field; treat missing like an empty selection.
  if (!selectedIds?.length) {
    return 0
  }
  const known = new Set(knownGroupIds)
  let selected = 0
  for (const id of selectedIds) {
    if (known.has(id)) {
      selected += 1
    }
  }
  return Math.max(selected, 1)
}

/** Drop pending creation rows whose repo is outside the active group selection. */
export function filterPendingCreationRefsForGroupFilter<Ref extends { repoId: string }>(
  refs: readonly Ref[],
  selectedIds: readonly string[],
  projectGroupIdOf: (ref: Ref) => string | null | undefined
): readonly Ref[] {
  if (selectedIds.length === 0 || refs.length === 0) {
    return refs
  }
  return refs.filter((ref) =>
    rowMatchesProjectGroupFilter(projectGroupIdOf(ref) ?? null, selectedIds)
  )
}

/** Keep selected group ids that still exist after a catalog refresh; keep Ungrouped. */
export function retainValidFilterProjectGroupIds(
  selectedIds: readonly string[],
  validGroupIds: ReadonlySet<string>
): readonly string[] {
  if (selectedIds.length === 0) {
    return selectedIds
  }
  return selectedIds.every(
    (id) => id === UNGROUPED_PROJECT_GROUP_FILTER_ID || validGroupIds.has(id)
  )
    ? selectedIds
    : selectedIds.filter((id) => id === UNGROUPED_PROJECT_GROUP_FILTER_ID || validGroupIds.has(id))
}

/** Checklist length: every group, plus Ungrouped when a project has none. */
export function countProjectGroupFilterChoices(
  groups: readonly Pick<ProjectGroup, 'id'>[],
  repos: readonly { projectGroupId?: string | null }[]
): number {
  if (groups.length === 0) {
    return 0
  }
  const hasUngrouped = repos.some((repo) => !repo.projectGroupId)
  return groups.length + (hasUngrouped ? 1 : 0)
}

/** Sidebar order: parents before children, then tab order and name. */
export function orderedProjectGroupFilterRows(
  groups: readonly Pick<
    ProjectGroup,
    'id' | 'name' | 'parentGroupId' | 'tabOrder' | 'executionHostId'
  >[]
): ProjectGroupFilterRow[] {
  const distinct = getDistinctProjectGroups(groups)
  const ids = new Set(distinct.map((group) => group.id))
  const byParent = new Map<string | null, typeof distinct>()
  for (const group of distinct) {
    const parent = group.parentGroupId && ids.has(group.parentGroupId) ? group.parentGroupId : null
    const list = byParent.get(parent) ?? []
    list.push(group)
    byParent.set(parent, list)
  }
  for (const list of byParent.values()) {
    list.sort(
      (left, right) =>
        left.tabOrder - right.tabOrder ||
        compareSidebarText(left.name, right.name) ||
        compareCodePoints(left.executionHostId ?? '', right.executionHostId ?? '') ||
        compareCodePoints(left.id, right.id)
    )
  }
  const rows: ProjectGroupFilterRow[] = []
  const walk = (parentId: string | null, depth: number): void => {
    for (const group of byParent.get(parentId) ?? []) {
      rows.push({ id: group.id, name: group.name, depth })
      walk(group.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}

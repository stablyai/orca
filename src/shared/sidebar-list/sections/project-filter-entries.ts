import type { Repo } from '../../repository/repo-types'
import { getRepoRoutingConnectionId } from '../../execution-host/execution-host'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../repository/appearance/repo-display-labels'
import {
  getProjectGroupingForRepo,
  type ProjectGroupingIndex,
  type ProjectSectionRepo
} from './project-section-grouping'

/** One sidebar project section's filter row; every host copy of the project selects together. */
export type ProjectFilterEntry<R extends ProjectSectionRepo = Repo> = {
  key: string
  label: string
  repo: R
  repoIds: string[]
  /** Every copy's own name, which can differ from the label. */
  names: string[]
  /** Every copy's path, so a search for one host's path still finds the project. */
  paths: string[]
  allRemote: boolean
}

// Why: the sidebar groups one project's host copies under one header, so the filter must list them once.
export function buildProjectFilterEntries<R extends ProjectSectionRepo>(
  repos: readonly R[],
  projectIndex: ProjectGroupingIndex | null
): ProjectFilterEntry<R>[] {
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  const byKey = new Map<string, ProjectFilterEntry<R>>()
  for (const repo of repos) {
    const grouping = getProjectGroupingForRepo(repo.id, repoMap, projectIndex)
    const entry = byKey.get(grouping.key)
    if (entry) {
      if (!entry.repoIds.includes(repo.id)) {
        entry.repoIds.push(repo.id)
      }
      if (!entry.names.includes(repo.displayName)) {
        entry.names.push(repo.displayName)
      }
      entry.paths.push(repo.path)
      entry.allRemote &&= getRepoRoutingConnectionId(repo) !== null
      continue
    }
    byKey.set(grouping.key, {
      key: grouping.key,
      label: grouping.label,
      repo: grouping.repo ?? repo,
      repoIds: [repo.id],
      names: [repo.displayName],
      paths: [repo.path],
      allRemote: getRepoRoutingConnectionId(repo) !== null
    })
  }
  const entries = [...byKey.values()]
  // Label rows as the sidebar labels its sections: same-named projects carry their parent folder.
  const labels = getRepoDisplayLabelsByPath(
    entries.map((entry) => ({ ...entry.repo, displayName: entry.label }))
  )
  for (const entry of entries) {
    entry.label = labels.get(getRepoDisplayLabelKey(entry.repo)) ?? entry.label
  }
  return entries
}

/** Drops a fully selected project's host copies from the saved filter; otherwise adds the missing ones. */
export function toggleProjectFilter(
  filterRepoIds: readonly string[],
  repoIds: readonly string[]
): string[] {
  const missing = repoIds.filter((id) => !filterRepoIds.includes(id))
  return missing.length > 0
    ? [...filterRepoIds, ...missing]
    : filterRepoIds.filter((id) => !repoIds.includes(id))
}

/** How much of a row's project the saved filter holds; some but not all came from a per-host filter. */
export function projectFilterEntrySelection(
  entry: Pick<ProjectFilterEntry, 'repoIds'>,
  selectedRepoIds: ReadonlySet<string>
): { selected: number; partial: boolean } {
  let selected = 0
  for (const id of entry.repoIds) {
    if (selectedRepoIds.has(id)) {
      selected += 1
    }
  }
  return { selected, partial: selected > 0 && selected < entry.repoIds.length }
}

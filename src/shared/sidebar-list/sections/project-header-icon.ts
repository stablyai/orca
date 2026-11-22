import type { Repo } from '../../repository/repo-types'
import type { ProjectGroupingIndex, ProjectSectionEntry } from './project-section-grouping'

// Why: an icon the user picked outranks the auto-detected GitHub avatar, which outranks none.
function getRepoIconPreference(icon: Repo['repoIcon']): number {
  if (!icon) {
    return 0
  }
  return icon.type === 'image' && icon.source === 'github' ? 1 : 2
}

/** The registration a project header draws its icon from: the most deliberate icon among all of the project's
 * registrations, then manual order, so which checkouts are visible cannot change it (#47096). */
export function getProjectHeaderIconRepo(
  section: ProjectSectionEntry<unknown, Repo>,
  repoMap: ReadonlyMap<string, Repo>,
  projectIndex: ProjectGroupingIndex | null,
  repoOrder: ReadonlyMap<string, number> | undefined
): Repo | undefined {
  const [sectionRepoId] = section.repoIds
  const repoIds = sectionRepoId
    ? projectIndex?.sharedHeaderRepoIdsByRepoId.get(sectionRepoId)
    : undefined
  if (!repoIds) {
    return section.repo
  }
  let best = section.repo
  let bestPreference = -1
  let bestRank = Number.POSITIVE_INFINITY
  for (const repoId of repoIds) {
    const repo = repoMap.get(repoId)
    if (!repo) {
      continue
    }
    const preference = getRepoIconPreference(repo.repoIcon)
    const rank = repoOrder?.get(repoId) ?? Number.POSITIVE_INFINITY
    if (preference > bestPreference || (preference === bestPreference && rank < bestRank)) {
      best = repo
      bestPreference = preference
      bestRank = rank
    }
  }
  return best
}

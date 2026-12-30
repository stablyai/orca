import type { Repo } from '../../repository/repo-types'

/** The sidebar's icon priority: an unset icon < a detected image < a picked/custom icon. */
export function projectIconRank({ repoIcon }: Pick<Repo, 'repoIcon'>): number {
  if (repoIcon === undefined) {
    return 0
  }
  return repoIcon?.type !== 'image' || repoIcon.source === 'upload' ? 2 : 1
}

/** Pick the project representative with the stronger icon, keeping the caller's preference on a tie. */
export function pickProjectIconRepo<T extends Pick<Repo, 'repoIcon'>>(
  current: T | undefined,
  candidate: T,
  preferCandidateOnTie = false
): T {
  if (!current) {
    return candidate
  }
  const currentRank = projectIconRank(current)
  const candidateRank = projectIconRank(candidate)
  return candidateRank > currentRank || (candidateRank === currentRank && preferCandidateOnTie)
    ? candidate
    : current
}

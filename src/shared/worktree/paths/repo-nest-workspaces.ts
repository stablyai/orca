import type { Repo } from '../../repository/repo-types'

/** The project's own "Folder per project" choice, otherwise the host's. */
export function repoNestsWorkspaces(
  repo: Pick<Repo, 'nestWorkspaces'> | undefined,
  settings: { nestWorkspaces: boolean }
): boolean {
  return repo?.nestWorkspaces ?? settings.nestWorkspaces
}

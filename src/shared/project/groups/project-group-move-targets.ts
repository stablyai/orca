import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { ProjectGroup } from './project-group-types'

/** One Move to group entry per group id: paired hosts can each list a copy of the same group. */
export function getProjectGroupMoveTargets(
  projectGroups: readonly ProjectGroup[],
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ProjectGroup[] {
  const repoHostId = getRepoExecutionHostId(repo)
  const targets = new Map<string, ProjectGroup>()
  for (const group of projectGroups) {
    const kept = targets.get(group.id)
    // Why: show the copy the move would join, so its name matches the project's own host.
    if (
      !kept ||
      (getRepoExecutionHostId(group) === repoHostId && getRepoExecutionHostId(kept) !== repoHostId)
    ) {
      targets.set(group.id, group)
    }
  }
  return [...targets.values()]
}

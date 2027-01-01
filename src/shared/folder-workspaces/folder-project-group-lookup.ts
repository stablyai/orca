import { getRepoExecutionHostId, parseExecutionHostId } from '../execution-host/execution-host'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { FolderWorkspace } from './folder-workspace-types'

type GroupOwner = Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>

function pairedHostIdOf(row: Pick<GroupOwner, 'connectionId' | 'executionHostId'>): string | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(row))
  return host?.kind === 'runtime' ? host.id : null
}

/** The groups this app lists itself, local and direct SSH. */
export function listOwnProjectGroups<G extends GroupOwner>(groups: readonly G[]): G[] {
  return groups.filter((group) => pairedHostIdOf(group) === null)
}

/** A group id is unique per computer only: a paired computer set up from a copy of this app's data
 *  repeats it. So a folder that names its host takes only that computer's group. */
export function createFolderProjectGroupLookup<G extends GroupOwner>(
  groups: readonly G[]
): (folder: Pick<FolderWorkspace, 'projectGroupId' | 'executionHostId'>) => G | undefined {
  const own = new Map(listOwnProjectGroups(groups).map((group) => [group.id, group]))
  const paired = new Map<string, G>()
  const firstPaired = new Map<string, G>()
  for (const group of groups) {
    const hostId = pairedHostIdOf(group)
    if (hostId) {
      paired.set(`${hostId}\0${group.id}`, group)
      if (!firstPaired.has(group.id)) {
        firstPaired.set(group.id, group)
      }
    }
  }
  return ({ projectGroupId, executionHostId }) => {
    const host = parseExecutionHostId(executionHostId)
    if (host?.kind === 'runtime') {
      return paired.get(`${host.id}\0${projectGroupId}`)
    }
    return own.get(projectGroupId) ?? (host ? undefined : firstPaired.get(projectGroupId))
  }
}

import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import type { ProjectHostSetup } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import type { WorktreeMeta } from '../../worktree/meta-types'
import {
  getProjectIdentityKey,
  projectHostSetupProjectionFromRepos
} from './project-host-setup-projection'

export function getProjectHostSetupForRepo(
  setups: readonly ProjectHostSetup[],
  repo: Repo
): ProjectHostSetup {
  // A repo id can exist on multiple hosts; the host-qualified setup is authoritative.
  const executionHostId = getRepoExecutionHostId(repo)
  return (
    setups.find((setup) => setup.repoId === repo.id && setup.hostId === executionHostId) ??
    projectHostSetupProjectionFromRepos([repo]).setups[0]
  )
}

export function getProjectHostSetupWorktreeMeta(
  setups: readonly ProjectHostSetup[],
  repo: Repo
): Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'> {
  const hostId = getRepoExecutionHostId(repo)
  const setup = setups.find((entry) => entry.repoId === repo.id && entry.hostId === hostId)
  if (!setup) {
    return { projectId: getProjectIdentityKey(repo), hostId, projectHostSetupId: repo.id }
  }
  return {
    projectId: setup.projectId,
    hostId: setup.hostId,
    projectHostSetupId: setup.id
  }
}

export function getWorkspaceOwnershipUpdates(
  ownership: Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'>,
  existing?: WorktreeMeta
): Partial<Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'>> {
  const sameSetup =
    existing?.projectHostSetupId === undefined ||
    existing.projectHostSetupId === ownership.projectHostSetupId
  return {
    // Repair legacy project identity only when host setup still matches.
    ...(sameSetup && existing?.projectId !== ownership.projectId
      ? { projectId: ownership.projectId }
      : {}),
    ...(sameSetup && existing?.hostId === undefined ? { hostId: ownership.hostId } : {}),
    ...(existing?.projectHostSetupId === undefined
      ? { projectHostSetupId: ownership.projectHostSetupId }
      : {})
  }
}

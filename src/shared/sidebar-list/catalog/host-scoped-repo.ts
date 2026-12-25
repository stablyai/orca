import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'

type Workspace = Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>

export function createHostScopedRepoOf(
  repos: readonly Repo[],
  repoMap: ReadonlyMap<string, Repo>
): (worktree: Workspace) => Repo | undefined {
  if (!repos.some((repo) => repoMap.get(repo.id) !== repo)) {
    return (worktree) => repoMap.get(worktree.repoId)
  }
  const rows = new Map<string, Repo>()
  for (const repo of repos) {
    const key = JSON.stringify([
      repo.id,
      getRepoExecutionHostId(repo),
      getRepoSshConnectionId(repo)
    ])
    rows.set(key, repo)
  }
  return (worktree) => {
    const owner = worktree.runtimeOwnerEnvironmentId?.trim()
    const host = owner
      ? toRuntimeExecutionHostId(owner)
      : (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
    const key = JSON.stringify([
      worktree.repoId,
      host,
      getSshTargetIdForExecutionHost(worktree.hostId)
    ])
    return rows.get(key) ?? repoMap.get(worktree.repoId)
  }
}

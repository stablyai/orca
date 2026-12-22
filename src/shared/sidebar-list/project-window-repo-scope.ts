import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { Repo } from '../repository/repo-types'
import type { ProjectWindowScope, ScopedRepoTarget } from './project-window-scope'
import type { RepoOfWorktree } from './row-types'

function workspaceRepoTargets(scope: ProjectWindowScope): readonly ScopedRepoTarget[] | undefined {
  return scope.kind === 'workspace' && scope.repoTargets?.length ? scope.repoTargets : undefined
}

export function matchesScopedRepoTarget(
  repoId: string,
  hostId: ExecutionHostId | undefined,
  scope: ProjectWindowScope
): boolean {
  if (scope.kind === 'pending') {
    return false
  }
  const targets = workspaceRepoTargets(scope)
  if (targets) {
    return targets.some((t) => t.repoId === repoId && (!hostId || t.hostId === hostId))
  }
  return repoId === scope.repoId && (!hostId || hostId === scope.hostId)
}

/** Scoped windows have no host sections to correct a same-id header from another host. */
export function projectWindowRepoMap(
  repoMap: Map<string, Repo>,
  repoOf: RepoOfWorktree,
  scope: ProjectWindowScope | undefined,
  defaultHostId: ExecutionHostId
): Map<string, Repo> {
  if (!scope || scope.kind === 'pending') {
    return repoMap
  }
  let scoped = repoMap
  for (const { repoId, hostId } of workspaceRepoTargets(scope) ?? [scope]) {
    if (repoId === null) {
      continue
    }
    const current = scoped.get(repoId)
    if (
      current &&
      matchesScopedRepoTarget(
        repoId,
        getRepoExecutionHostIdOrDefault(current, defaultHostId),
        scope
      )
    ) {
      continue
    }
    if (scoped === repoMap) {
      scoped = new Map(repoMap)
    }
    const repo = repoOf({ repoId, hostId })
    if (repo && getRepoExecutionHostIdOrDefault(repo, defaultHostId) === hostId) {
      scoped.set(repoId, repo)
    } else {
      scoped.delete(repoId)
    }
  }
  return scoped
}

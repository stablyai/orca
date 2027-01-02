import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'

export type WorkspaceHookOwner = Pick<
  Repo,
  'id' | 'path' | 'displayName' | 'kind' | 'hookSettings' | 'connectionId' | 'executionHostId'
>

export function projectGroupHookOwner(group: ProjectGroup): WorkspaceHookOwner | null {
  return group.parentPath
    ? {
        id: projectGroupHookTrustKey(group),
        path: group.parentPath,
        displayName: group.name,
        kind: 'folder',
        hookSettings: group.hookSettings,
        connectionId: group.connectionId,
        executionHostId: getRepoExecutionHostId(group)
      }
    : null
}

const GROUP_HOOK_PREFIX = 'group-hooks:'

export function projectGroupHookTrustKey(
  group: Pick<ProjectGroup, 'id'> & Partial<Pick<ProjectGroup, 'executionHostId' | 'connectionId'>>
): string {
  return `${GROUP_HOOK_PREFIX}${JSON.stringify([getRepoExecutionHostId(group), group.id])}`
}

export function isProjectGroupHookTrustKey(key: string): boolean {
  return key.startsWith(GROUP_HOOK_PREFIX)
}

/** A group's key under another name of the same host; null for a group of any other host. */
export function renameProjectGroupHookTrustHost(
  key: string,
  from: ExecutionHostId,
  to: ExecutionHostId
): string | null {
  if (!isProjectGroupHookTrustKey(key)) {
    return key
  }
  if (projectGroupHookTrustHost(key) !== from) {
    return null
  }
  const [, id]: [string, string] = JSON.parse(key.slice(GROUP_HOOK_PREFIX.length))
  // Any other spelling is no approval on the host either.
  return projectGroupHookTrustKey({ id, executionHostId: from }) === key
    ? projectGroupHookTrustKey({ id, executionHostId: to })
    : null
}

export function projectGroupHookTrustHost(
  key: string
): ReturnType<typeof normalizeExecutionHostId> {
  if (!isProjectGroupHookTrustKey(key)) {
    return null
  }
  try {
    const identity: unknown = JSON.parse(key.slice(GROUP_HOOK_PREFIX.length))
    return Array.isArray(identity) &&
      typeof identity[0] === 'string' &&
      typeof identity[1] === 'string'
      ? normalizeExecutionHostId(identity[0])
      : null
  } catch {
    return null
  }
}

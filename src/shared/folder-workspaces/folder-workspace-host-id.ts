import type { FolderHostWorkspace } from './folder-workspace-execution-host'
import type { FolderWorkspace } from './folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'

/** Resolve inheritance in the same read as the folders, without changing the stored rows. */
export function snapshotFolderConnections(
  rows: FolderWorkspace[],
  groups: readonly ProjectGroup[]
): FolderWorkspace[] {
  const connections = new Map(groups.map((group) => [group.id, getRepoSshConnectionId(group)]))
  return rows.map((row) =>
    row.connectionId
      ? row
      : {
          ...row,
          connectionId: connections.get(row.projectGroupId) ?? null,
          connectionResolved: true
        }
  )
}

/** Older paired hosts send raw rows. Pin their first known group, including a local one. */
export function withPairedFolderConnection(
  row: FolderWorkspace,
  group: ProjectGroup | null
): FolderWorkspace {
  return !row.connectionResolved &&
    !row.connectionId &&
    group &&
    parseExecutionHostId(row.executionHostId)?.kind === 'runtime'
    ? { ...row, connectionId: group.connectionId ?? null, connectionResolved: true }
    : row
}

export function getFolderWorkspaceHostId(
  workspace: FolderHostWorkspace,
  projectGroups: readonly ProjectGroup[]
): ExecutionHostId {
  const explicitHostId = parseExecutionHostId(workspace.executionHostId)?.id
  if (explicitHostId) {
    return explicitHostId
  }
  if (workspace.connectionId) {
    return toSshExecutionHostId(workspace.connectionId)
  }
  let matchingHostId: ExecutionHostId | undefined
  for (const group of projectGroups) {
    if (group.id !== workspace.projectGroupId) {
      continue
    }
    const hostId = getRepoExecutionHostId(group)
    if (matchingHostId === undefined) {
      matchingHostId = hostId
    } else if (matchingHostId !== hostId) {
      return LOCAL_EXECUTION_HOST_ID
    }
  }
  return matchingHostId ?? LOCAL_EXECUTION_HOST_ID
}

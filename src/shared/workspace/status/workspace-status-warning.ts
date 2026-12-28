import type { WorkspaceStatusDefinition } from '../../worktree/types'
import {
  getWorkspaceStatus,
  isWorkspaceStatusId,
  normalizeWorkspaceStatuses
} from './workspace-statuses'

export type WorkspaceStatusWarning = {
  code: 'UNKNOWN_WORKSPACE_STATUS'
  message: string
  details: { requestedId: string; effectiveId: string; validIds: string[] }
}

function readColumns(readStatuses: () => unknown): WorkspaceStatusDefinition[] | undefined {
  try {
    return normalizeWorkspaceStatuses(readStatuses())
  } catch {
    // A columns read must not turn a successful metadata write into a failure.
    return undefined
  }
}

/** The column id for an exact id or a unique column name; anything else stays as typed. */
export function resolveWorkspaceStatusInput(
  input: string | undefined,
  readStatuses: () => unknown
): string | undefined {
  if (input === undefined) {
    return undefined
  }
  const statuses = readColumns(readStatuses) ?? []
  if (statuses.some((status) => status.id === input)) {
    return input
  }
  const name = input.trim().toLowerCase()
  const named = statuses.filter((status) => status.label.toLowerCase() === name)
  return named.length === 1 ? named[0].id : input
}

export function getWorkspaceStatusWarning(
  requestedId: string | undefined,
  readStatuses: () => unknown
): WorkspaceStatusWarning | undefined {
  if (requestedId === undefined) {
    return undefined
  }
  const statuses = readColumns(readStatuses)
  if (!statuses || isWorkspaceStatusId(requestedId, statuses)) {
    return undefined
  }
  const effectiveId = getWorkspaceStatus({ workspaceStatus: requestedId }, statuses)
  const label = statuses.find((status) => status.id === effectiveId)?.label ?? effectiveId
  const validIds = statuses.map((status) => status.id)
  const columns = statuses.map((status) => `${status.id} (${JSON.stringify(status.label)})`)
  return {
    code: 'UNKNOWN_WORKSPACE_STATUS',
    message: `Unknown workspace status ${JSON.stringify(requestedId)}. The board will show this workspace under ${JSON.stringify(label)} (${effectiveId}). Valid status ids: ${columns.join(', ')}. The requested value was saved.`,
    details: { requestedId, effectiveId, validIds }
  }
}

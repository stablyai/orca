import { isPlainRecord } from '../../validation/plain-record'
import { normalizeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'

/** The agent an Activity row opens, wherever its tab is drawn. */
export type ActivityAgentTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId
  tabId: string
  paneKey: string
}

export function parseActivityAgentTarget(value: unknown): ActivityAgentTarget | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { worktreeId, tabId, paneKey } = value
  const executionHostId =
    typeof value.executionHostId === 'string'
      ? normalizeExecutionHostId(value.executionHostId)
      : null
  return typeof worktreeId === 'string' &&
    worktreeId &&
    typeof tabId === 'string' &&
    typeof paneKey === 'string' &&
    paneKey &&
    executionHostId
    ? { worktreeId, executionHostId, tabId, paneKey }
    : null
}

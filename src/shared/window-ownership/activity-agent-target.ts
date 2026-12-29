import { isPlainRecord } from '../validation/plain-record'
import { normalizeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'

const MAX_TARGET_PART_LENGTH = 512

export type ActivityAgentTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId
  tabId: string
  paneKey: string
}

function isTargetPart(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TARGET_PART_LENGTH
}

export function parseActivityAgentTarget(value: unknown): ActivityAgentTarget | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { worktreeId, tabId, paneKey } = value
  const executionHostId = isTargetPart(value.executionHostId)
    ? normalizeExecutionHostId(value.executionHostId)
    : null
  return isTargetPart(worktreeId) && isTargetPart(tabId) && isTargetPart(paneKey) && executionHostId
    ? { worktreeId, executionHostId, tabId, paneKey }
    : null
}

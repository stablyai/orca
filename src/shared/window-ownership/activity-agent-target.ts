import { isPlainRecord } from '../validation/plain-record'
import { normalizeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'

const MAX_TARGET_PART_LENGTH = 512
const MAX_WORKTREE_ID_LENGTH = 8192

export type ActivityAgentTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId
  tabId: string
  paneKey: string
}

function isTargetPart(value: unknown, maxLength = MAX_TARGET_PART_LENGTH): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength
}

export function parseActivityAgentTarget(value: unknown): ActivityAgentTarget | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { worktreeId, tabId, paneKey } = value
  const executionHostId = isTargetPart(value.executionHostId)
    ? normalizeExecutionHostId(value.executionHostId)
    : null
  return isTargetPart(worktreeId, MAX_WORKTREE_ID_LENGTH) &&
    isTargetPart(tabId) &&
    isTargetPart(paneKey) &&
    executionHostId
    ? { worktreeId, executionHostId, tabId, paneKey }
    : null
}

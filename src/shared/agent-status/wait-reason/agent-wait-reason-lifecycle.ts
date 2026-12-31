import type { AgentStatusState, AgentWorkingMode } from '../contracts/agent-status-types'

/** Ephemeral host-tracked external wait reason for a single agent session or terminal pane. */
export type StoredAgentWaitReason = {
  reason: string
  setAt: number
  /** Session state when waitReason was set, distinguishing in-turn waits from idle waits. */
  setInState: AgentStatusState | null
  turnStartedAt?: number
  personSentAt?: number
  turnEndedAt?: number
  /** The tool call that ran `orca agent wait-reason`, so its own completion does not clear the reason it set. */
  originToolUseId?: string
  originToolName?: string
  originToolInput?: string
}

export type WaitReasonTransitionInput = {
  nextState: AgentStatusState
  workingMode?: AgentWorkingMode
  hookEventName?: string
  isReplay?: boolean
  sessionCleared?: boolean
  sessionBoundary?: boolean
  turnStartedAt?: number
  personSentAt?: number
  turnEndedAt?: number
  toolUseId?: string
  toolName?: string
  toolInput?: string
}

// File-mutating tools across supported agents unambiguously signal resumed implementation work.
const SUBSTANTIVE_WORK_TOOLS: ReadonlySet<string> = new Set([
  'edit',
  'write',
  'multiedit',
  'notebookedit',
  'patch',
  'apply_patch',
  'applypatch',
  'write_file',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'delete_file',
  'str_replace',
  'str_replace_editor',
  'insert_edit_into_file',
  'file_edit',
  'file_write'
])

function normalizeToolKey(toolName: string | undefined): string {
  return (
    toolName
      ?.trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_') ?? ''
  )
}

export function isSubstantiveWorkTool(toolName?: string): boolean {
  const key = normalizeToolKey(toolName)
  return key.length > 0 && SUBSTANTIVE_WORK_TOOLS.has(key)
}

function isNewTurnAnchor(
  stored: StoredAgentWaitReason,
  next: Pick<WaitReasonTransitionInput, 'turnStartedAt' | 'personSentAt'>
): boolean {
  if (
    next.personSentAt !== undefined &&
    next.personSentAt > 0 &&
    stored.personSentAt !== undefined &&
    next.personSentAt > stored.personSentAt
  ) {
    return true
  }
  if (
    next.turnStartedAt !== undefined &&
    next.turnStartedAt > 0 &&
    stored.turnStartedAt !== undefined &&
    next.turnStartedAt > stored.turnStartedAt
  ) {
    return true
  }
  return false
}

/** Decide whether a session status transition auto-clears an active wait reason. */
export function shouldClearWaitReasonOnTransition(
  stored: StoredAgentWaitReason,
  transition: WaitReasonTransitionInput
): boolean {
  if (transition.isReplay === true) {
    return false
  }
  if (transition.sessionCleared === true || transition.sessionBoundary === true) {
    return true
  }
  if (transition.hookEventName === 'UserPromptSubmit') {
    return true
  }
  if (isNewTurnAnchor(stored, transition)) {
    return true
  }
  // A wait set while idle/done clears as soon as work resumes or another turn finishes.
  if (stored.setInState === 'done') {
    if (transition.nextState === 'working') {
      return true
    }
    if (
      transition.nextState === 'done' &&
      transition.turnEndedAt !== undefined &&
      stored.turnEndedAt !== undefined &&
      transition.turnEndedAt > stored.turnEndedAt
    ) {
      return true
    }
    return false
  }
  // A wait set during active work clears when the agent finishes its turn.
  if (transition.nextState === 'done') {
    return true
  }
  // Do not clear when the CLI tool call that published this wait reason finishes or updates.
  if (
    stored.originToolUseId !== undefined &&
    transition.toolUseId !== undefined &&
    transition.toolUseId === stored.originToolUseId
  ) {
    return false
  }
  if (
    transition.nextState === 'working' &&
    transition.workingMode !== 'monitoring' &&
    isSubstantiveWorkTool(transition.toolName)
  ) {
    return true
  }
  return false
}

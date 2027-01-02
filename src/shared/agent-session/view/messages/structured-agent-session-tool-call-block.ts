// Share tool-action projection between chat and sidebar so status names exactly the tool block the transcript draws.

import { journalTaskCall } from '../../journal/agent-session-journal-task-list'
import type {
  AgentJournalDiffItem,
  AgentJournalItemBody,
  AgentJournalToolCallItem
} from '../../journal/agent-session-journal-types'
import type { NativeChatToolCallBlock } from '../../../native-chat/native-chat-types'
import { toolCallDurationMs } from '../../../native-chat/tools/native-chat-tool-identity'
import {
  mcpAppVersion,
  type AgentJournalMcpApp,
  type NativeChatMcpAppRef
} from '../../../native-chat/mcp-apps/native-chat-mcp-app'

export type StructuredAgentSessionToolAction = AgentJournalToolCallItem | AgentJournalDiffItem

// Codex rewrites an edit's `apply_patch` call into a diff once its changes exist.
export function isStructuredAgentSessionToolAction(
  body: AgentJournalItemBody | undefined
): body is StructuredAgentSessionToolAction {
  return body?.kind === 'tool-call' || body?.kind === 'diff'
}

/** Diffs have no lifecycle and are settled, or completed edits would remain running all turn. */
export function isRunningStructuredAgentSessionToolAction(
  action: StructuredAgentSessionToolAction
): boolean {
  return action.kind === 'tool-call' && action.state === 'running'
}

/** Use row itemId when provider call ID is absent so the result cannot pair with another row’s oldest unanswered call. */
export function structuredAgentSessionToolCallBlock(
  action: StructuredAgentSessionToolAction,
  itemId: string
): NativeChatToolCallBlock {
  if (action.kind === 'diff') {
    return {
      type: 'tool-call',
      name: 'Diff',
      input: { path: action.path, ...(action.paths ? { paths: action.paths } : {}) },
      callId: itemId
    }
  }
  const call = journalTaskCall(itemId, action)
  const durationMs = toolCallDurationMs(action)
  return {
    type: 'tool-call',
    name: call.name,
    input: call.input,
    ...(action.taskInputShortened ? { taskInputShortened: true } : {}),
    state: action.state,
    ...(action.endedAs !== undefined ? { endedAs: action.endedAs } : {}),
    callId: action.callId ?? itemId,
    ...(action.mcpIdentity !== undefined ? { mcpIdentity: action.mcpIdentity } : {}),
    ...(action.exitCode !== undefined ? { exitCode: action.exitCode } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(action.startedAt !== undefined ? { startedAt: action.startedAt } : {}),
    ...(action.completedAt !== undefined ? { completedAt: action.completedAt } : {}),
    ...(action.webSearchResults !== undefined ? { webSearchResults: action.webSearchResults } : {}),
    ...(action.outputImagePaths !== undefined ? { outputImagePaths: action.outputImagePaths } : {}),
    ...(action.readImagePaths !== undefined ? { readImagePaths: action.readImagePaths } : {}),
    ...(action.mcpApp !== undefined ? { mcpApp: nativeChatMcpAppRef(action.mcpApp, itemId) } : {})
  }
}

function nativeChatMcpAppRef(saved: AgentJournalMcpApp, itemId: string): NativeChatMcpAppRef {
  const { snapshotPath: _snapshot, documentPath: _document, ...app } = saved
  return { ...app, itemId, version: mcpAppVersion(saved) }
}

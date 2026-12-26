import { shortenedTaskListCalls } from '../../native-chat/input/task-lists/native-chat-task-list'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  CODEX_BROWSER_COMPLETION_PRESENTATION,
  codexBrowserCompletionTitle
} from '../journal/codex-browser-completion'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat/native-chat-types'
import { agentJournalToolCallLifecycle } from '../journal/agent-journal-tool-call-lifecycle'
import { connectorMessageShown } from '../../connector-asker-prompt'
import { antigravityAssistantEchoDisplayText } from './messages/antigravity-task-notice-echo-display-text'
import { antigravityUserDisplayText } from './messages/antigravity-orca-context-prefix'
import { claudeSavedPromptBlocks } from './messages/claude-saved-prompt'
import { withoutCodexAutomationCardBlocks } from './messages/codex-automation-cards'
import { codexHeartbeatDisplayText } from './messages/codex-heartbeat-display-text'
import { structuredAgentSessionStatusBlock } from './structured-agent-session-status-block'
import {
  isStructuredAgentSessionToolAction,
  structuredAgentSessionToolCallBlock
} from './messages/structured-agent-session-tool-call-block'

/** Only transport-clipped output has a fetchable remainder; older saved truncations have none. */
function toolResult(
  item: AgentJournalRenderItem,
  payload: { head: string; truncated: boolean; byteLength: number },
  callId: string | undefined
) {
  return {
    type: 'tool-result' as const,
    output: payload.truncated ? `${payload.head}\n… (${payload.byteLength} bytes)` : payload.head,
    callId,
    ...(item.shortened && payload.truncated ? { fullOutputItemId: item.itemId } : {})
  }
}

export function itemBlocks(source: AgentJournalRenderItem): {
  role: NativeChatMessage['role']
  blocks: NativeChatBlock[]
  drawnMarkdown?: string
} | null {
  const item = withoutCodexAutomationCardBlocks(source)
  if (!item) {
    return null
  }
  const body = item.body
  if (body.kind === 'message') {
    const browserTitle = codexBrowserCompletionTitle(item)
    if (browserTitle !== null) {
      return {
        role: 'system',
        blocks: [
          { type: 'text', text: browserTitle, presentation: CODEX_BROWSER_COMPLETION_PRESENTATION }
        ]
      }
    }
    const prompt = claudeSavedPromptBlocks(item)
    if (prompt) {
      return prompt.length ? { role: body.role, blocks: prompt } : null
    }
    const [first] = body.blocks
    if (body.blocks.length === 1 && first?.type === 'text') {
      let text: string | null | undefined
      if (body.role === 'assistant') {
        const heartbeat = codexHeartbeatDisplayText(item)
        text = heartbeat === undefined ? antigravityAssistantEchoDisplayText(item) : heartbeat
      } else if (body.role === 'user') {
        text = antigravityUserDisplayText(item)
      }
      if (text === null) {
        return null
      }
      if (text !== undefined) {
        return { role: body.role, blocks: [{ ...first, text }] }
      }
    }
    return { role: body.role, ...connectorMessageShown(body) }
  }
  if (isStructuredAgentSessionToolAction(body)) {
    const call = structuredAgentSessionToolCallBlock(body, item.itemId)
    if (item.taskInputShortened) {
      shortenedTaskListCalls.add(call)
    }
    // Call/result share one row; use its call ID to pair them.
    if (body.kind === 'diff') {
      return { role: 'assistant', blocks: [call, toolResult(item, body.patch, call.callId)] }
    }
    return {
      role: 'assistant',
      blocks: [
        call,
        ...(body.output
          ? [
              {
                ...toolResult(item, body.output, call.callId),
                ...(body.incompletePrEvidence ? { incompletePrEvidence: true as const } : {}),
                // Interrupted output is not an error reported by the tool.
                isError: agentJournalToolCallLifecycle(body) === 'failed',
                ...(body.editPatch ? { editPatch: body.editPatch } : {})
              }
            ]
          : [])
      ]
    }
  }
  if (body.kind === 'approval') {
    if (body.resolution.state === 'pending') {
      return null
    }
    return {
      role: 'system',
      blocks: [
        {
          type: 'text',
          text: `${body.title}\n${body.detail ?? ''}\n${body.resolution.state}`.trim()
        }
      ]
    }
  }
  if (body.kind === 'question') {
    if (body.resolution.state === 'pending') {
      return null
    }
    const choices = body.options.map((option) => option.label).join(' · ')
    return {
      role: 'system',
      blocks: [{ type: 'text', text: `${body.question}\n${choices}`.trim() }]
    }
  }
  // Turn records are timing only; unknown newer-host kinds must not become text.
  if (
    body.kind !== 'status' ||
    body.turnLifecycle ||
    body.presentation === 'history-catch-up' ||
    body.presentation === 'poisoned-session'
  ) {
    return null
  }
  return {
    role: 'system',
    blocks: [structuredAgentSessionStatusBlock(body, item.turnScope, item.itemId)]
  }
}

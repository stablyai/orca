import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../journal/agent-session-journal-types'
import {
  CODEX_BROWSER_COMPLETION_PRESENTATION,
  codexBrowserCompletionTitle
} from '../journal/codex-browser-completion'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat/native-chat-types'
import { agentJournalToolCallLifecycle } from '../journal/agent-journal-tool-call-lifecycle'
import { connectorMessageShown } from '../../connector-asker-prompt'
import { antigravityAssistantEchoDisplayText } from './messages/antigravity-task-notice-echo-display-text'
import { antigravityUserDisplayText } from './messages/antigravity-orca-context-prefix'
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

const hookApprovalReason = 'plugin contents changed; hook approval required'
const hookApprovalEvents = ['sessionStart', 'userPromptSubmit', 'preToolUse']

/** Only the chat projection drops these completed hook failures. The journal retains their frames. */
function isCodexHookApprovalNotice(body: AgentJournalStatusItem): boolean {
  const frame = body.providerFrame
  if (
    frame?.provider !== 'codex' ||
    frame.kind !== 'notification:hook/completed' ||
    body.tone !== 'error' ||
    body.failure !== undefined ||
    body.presentation !== undefined
  ) {
    return false
  }
  if (frame.payload.truncated) {
    // The host summarizes all error entries before bounding the frame.
    return hookApprovalEvents.some((event) => {
      const label = event[0]!.toUpperCase() + event.slice(1)
      const prefix = `Codex ${label} hook failed: `
      return (
        body.text.startsWith(prefix) &&
        body.text
          .slice(prefix.length)
          .split('\n')
          .every((line) => line === hookApprovalReason)
      )
    })
  }
  try {
    const run = JSON.parse(frame.payload.head)?.run
    return (
      run?.status === 'failed' &&
      hookApprovalEvents.includes(run.eventName) &&
      Array.isArray(run.entries) &&
      run.entries.length > 0 &&
      run.entries.every(
        (entry: { kind?: unknown; text?: unknown } | null) =>
          entry?.kind === 'error' && entry.text === hookApprovalReason
      )
    )
  } catch {
    return false
  }
}

export function itemBlocks(item: AgentJournalRenderItem): {
  role: NativeChatMessage['role']
  blocks: NativeChatBlock[]
  drawnMarkdown?: string
} | null {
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
                // Interrupted output is not an error reported by the tool.
                isError: agentJournalToolCallLifecycle(body) === 'failed'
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
    body.presentation === 'poisoned-session' ||
    isCodexHookApprovalNotice(body)
  ) {
    return null
  }
  return {
    role: 'system',
    blocks: [structuredAgentSessionStatusBlock(body, item.turnScope, item.itemId)]
  }
}

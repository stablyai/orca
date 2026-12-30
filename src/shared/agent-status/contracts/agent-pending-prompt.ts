import type { NativeChatApprovalOwnOption } from '../../native-chat/input/approvals/native-chat-approval-journal-copy'
import type { AgentStatusIpcPayload } from './agent-status-ipc-payload'
import { hookRowAgentPhase } from '../lifecycle/agent-transitions'
import { parseAskFromStatus } from '../../native-chat/input/native-chat-ask'
import {
  buildAskAnswerKeys,
  buildCodexAskAnswerKeys
} from '../../native-chat/input/questions/native-chat-ask-answer'
import { parseNativeChatApprovalEnvelope } from '../../native-chat/input/approvals/native-chat-approval-envelope'
import {
  resolveNativeChatTranscriptAgent,
  shouldStepNativeChatAskAnswer
} from '../../native-chat/native-chat-agent-support'

export type PendingPromptOption = {
  id: string
  label: string
  description?: string
  /** Set when Orca worded the label, not the agent. For apps this host draws; never sent to the cloud. */
  own?: NativeChatApprovalOwnOption
}

/** Remote-answerable terminal prompts; treat unknown future kinds as unsupported. */
export type PendingPrompt =
  | {
      kind: 'approval'
      promptId: string
      tool: string
      summary?: string
      /** What is to be allowed is missing, cut or redacted. For apps this host draws, like `own`. */
      isPartial?: true
      options: PendingPromptOption[]
    }
  | {
      kind: 'question'
      promptId: string
      question: string
      header?: string
      options: PendingPromptOption[]
      byReply?: true
      outlivesTurn?: true
    }
  /** The agent is waiting on something only Orca's own views can answer. */
  | { kind: 'unsupported'; promptId: string; text?: string; byReply?: true }

type PromptRow = Pick<
  AgentStatusIpcPayload,
  'state' | 'interrupted' | 'mainAgent' | 'interactivePrompt' | 'toolName'
>

/** The row's prompt and the bytes each offered option writes; null while the agent is not waiting. */
export function readAgentPromptAnswers(
  row: PromptRow,
  agent: string,
  promptId: string,
  /** Whether this agent's status hooks and answer keys are known; without them only Orca can answer. */
  answerable: boolean
): { prompt: PendingPrompt; keysByOption: ReadonlyMap<string, string> } | null {
  if (hookRowAgentPhase(row) !== 'needs-you') {
    return null
  }
  const unsupported = {
    prompt: { kind: 'unsupported' as const, promptId },
    keysByOption: new Map()
  }
  if (!answerable || resolveNativeChatTranscriptAgent(agent) === null) {
    return unsupported
  }
  const approval = parseNativeChatApprovalEnvelope(row.interactivePrompt, agent)
  if (approval) {
    return {
      prompt: {
        kind: 'approval',
        promptId,
        tool: approval.tool,
        ...(approval.summary ? { summary: approval.summary } : {}),
        options: [
          { id: 'allow_once', label: 'Allow once' },
          { id: 'reject_once', label: 'Reject' }
        ]
      },
      keysByOption: new Map([
        ['allow_once', approval.allowSend],
        ['reject_once', approval.denySend]
      ])
    }
  }
  const ask = parseAskFromStatus(row.interactivePrompt, row.toolName)
  const question = ask?.questions.length === 1 ? ask.questions[0] : undefined
  if (!ask || !question || question.multiSelect || ask.replyAsMessage) {
    return unsupported
  }
  if (!shouldStepNativeChatAskAnswer(agent)) {
    return unsupported
  }
  const keysByOption = new Map<string, string>()
  const options = question.options.flatMap((option, index): PendingPromptOption[] => {
    const selections = [{ indices: [index] }]
    const groups =
      resolveNativeChatTranscriptAgent(agent) === 'codex'
        ? buildCodexAskAnswerKeys(ask, selections)
        : buildAskAnswerKeys(ask, selections)
    // A pick that takes more than one keystroke needs the paced writer only Orca's views run.
    const only = groups.length === 1 ? groups[0] : undefined
    if (!only || !('raw' in only)) {
      return []
    }
    const id = String(index + 1)
    keysByOption.set(id, only.raw)
    return [
      {
        id,
        label: option.label,
        ...(option.description ? { description: option.description } : {})
      }
    ]
  })
  if (options.length === 0 || options.length !== question.options.length) {
    return unsupported
  }
  return {
    prompt: {
      kind: 'question',
      promptId,
      question: question.question,
      ...(question.header ? { header: question.header } : {}),
      options
    },
    keysByOption
  }
}

// A workflow agent's own transcript, shaped as the rows a subagent's view already draws.

import type { AgentChildWorkView } from '../../../agent-status/child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgent } from '../../../agent-status/child-work/agent-status-child-work-workflow'
import {
  workflowRunView,
  type WorkflowRunAgentState
} from '../../../agent-status/presentation/workflow-run-view'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../native-chat-types'

const PREFIX = 'workflow-agent:'
/** The tool a workflow agent answers through when its script asked for a shape. */
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

/** Opens like a subagent, under an id no provider's own subagent can carry. */
export const workflowAgentViewId = (agentId: string): string => `${PREFIX}${agentId}`

export function workflowAgentIdOfView(viewId: string | null): string | null {
  return viewId?.startsWith(PREFIX) ? viewId.slice(PREFIX.length) : null
}

const STATES: Record<WorkflowRunAgentState, NativeChatSubagentState> = {
  running: 'working',
  queued: 'idle',
  done: 'completed',
  failed: 'failed',
  stopped: 'stopped',
  'not-run': 'stopped',
  unknown: 'unverifiable'
}

function entry(
  agent: Omit<AgentChildWorkWorkflowAgent, 'state' | 'phaseIndex'> & {
    agentId: string
    state: WorkflowRunAgentState
  }
): NativeChatSubagentEntry {
  const { startedAt, durationMs } = agent
  return {
    id: workflowAgentViewId(agent.agentId),
    label: agent.label,
    state: STATES[agent.state],
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.tokens ? { tokens: agent.tokens } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(startedAt !== undefined && durationMs !== undefined
      ? { settledAt: startedAt + durationMs }
      : {}),
    ...(agent.error ? { lastMessage: agent.error } : {})
  }
}

/** Every started agent of the run holding `agentId`, in script order: the header's switcher. */
export function workflowAgentEntries(
  views: readonly AgentChildWorkView[],
  agentId: string,
  clockOffsetMs = 0
): NativeChatSubagentEntry[] {
  const view = views.find((candidate) =>
    candidate.workflow?.agents.some((agent) => agent.agentId === agentId)
  )
  const run = view && workflowRunView(view, { clockOffsetMs })
  return (run?.phases ?? [])
    .flatMap((phase) => [...phase.agents, ...phase.rest])
    .sort((a, b) => a.index - b.index)
    .flatMap((agent) => (agent.agentId ? [entry({ ...agent, agentId: agent.agentId })] : []))
}

/** The agent's answer: its closing words, else the shaped output its script asked for. */
function replyOf(messages: readonly NativeChatMessage[]): string | undefined {
  for (const message of messages.toReversed()) {
    if (message.role !== 'assistant') {
      continue
    }
    const text = message.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
      .trim()
    if (text) {
      return text
    }
    const output = message.blocks.findLast(
      (block) => block.type === 'tool-call' && block.name === STRUCTURED_OUTPUT_TOOL
    )
    if (output?.type === 'tool-call') {
      return `\`\`\`json\n${JSON.stringify(output.input, null, 2)}\n\`\`\``
    }
  }
  return undefined
}

/** Claude's words to the model ahead of a task its script computed. */
const HARNESS_FRAME = /^\[Workflow harness[^\]]*\][^\n]*task text follows:\s*\n/

/** The task alone: the frame dropped, and the indent it adds to every line taken back. */
function withoutHarnessFrame(message: NativeChatMessage): NativeChatMessage {
  const [first, ...rest] = message.blocks
  if (message.role !== 'user' || first?.type !== 'text' || !HARNESS_FRAME.test(first.text)) {
    return message
  }
  const text = first.text.replace(HARNESS_FRAME, '').replace(/^ {2}/gm, '')
  return { ...message, blocks: [{ ...first, text }, ...rest] }
}

/** The task its script gave it, taken off the front of its rows; earlier rows left out may hold it. */
export function workflowAgentTask(
  transcript: readonly NativeChatMessage[],
  hasMore: boolean
): { task?: string; rows: readonly NativeChatMessage[] } {
  const first = transcript[0]
  if (hasMore || first?.role !== 'user' || !first.blocks.every((block) => block.type === 'text')) {
    return { rows: transcript }
  }
  const task = withoutHarnessFrame(first)
    .blocks.map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
    .trim()
  return task ? { task, rows: transcript.slice(1) } : { rows: transcript }
}

/** One roster row naming the run's agents, then the open agent's rows filed under it. */
export function workflowAgentMessages(
  agentId: string,
  entries: readonly NativeChatSubagentEntry[],
  transcript: readonly NativeChatMessage[]
): NativeChatMessage[] {
  const id = workflowAgentViewId(agentId)
  const reply = replyOf(transcript)
  return [
    {
      id: `${id}:roster`,
      role: 'assistant',
      source: 'transcript',
      timestamp: null,
      blocks: [
        {
          type: 'subagent-group',
          groupId: id,
          agents: entries.map((agent) =>
            agent.id === id && agent.state === 'completed' && reply
              ? { ...agent, lastMessage: reply }
              : agent
          )
        }
      ]
    },
    ...transcript.map((message) => ({ ...withoutHarnessFrame(message), agentId: id }))
  ]
}

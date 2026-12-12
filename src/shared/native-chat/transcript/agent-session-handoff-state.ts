import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'
import type { AgentJournalThreadGoal } from '../../agent-session/journal/agent-session-journal-types'
import { clipAtWord, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  nativeChatTaskLabel,
  type NativeChatTaskStatus
} from '../input/task-lists/native-chat-task-list'
import { projectNativeChatTaskListFrames } from '../input/task-lists/native-chat-task-list-frames'
import { nativeChatDockedTaskList } from '../input/task-lists/native-chat-task-list-state'
import type { NativeChatMessage } from '../native-chat-types'

const MAX_HANDOFF_STATE_CHARS = 2_000
const MAX_GOAL_OBJECTIVE_CHARS = 1_000
const MAX_TASKS = 20
const MAX_TASK_CHARS = 120
const MAX_TASK_LIST_CHARS = 1_000

const TASK_STATUS_MARKER: Record<NativeChatTaskStatus, string> = {
  completed: '[x]',
  in_progress: '[>]',
  skipped: '[-]',
  failed: '[!]',
  pending: '[ ]',
  cancelled: '[~]'
}

export function formatAgentSessionHandoffState(args: {
  goal: AgentJournalThreadGoal | null
  goalProvider?: AgentType | null
  messages: readonly NativeChatMessage[]
}): string {
  const lines: string[] = []
  if (args.goal && args.goal.status !== 'complete') {
    const objective = clipAtWord(args.goal.objective, MAX_GOAL_OBJECTIVE_CHARS)
    if (objective) {
      const providerLabel =
        args.goalProvider && args.goalProvider !== 'unknown'
          ? formatAgentTypeLabel(args.goalProvider)
          : null
      const origin = providerLabel
        ? `paused while you run; set earlier with ${providerLabel}`
        : 'paused while you run'
      lines.push(`Goal (${origin}): ${objective} \u2014 status: ${args.goal.status}`)
    }
  }
  const docked = nativeChatDockedTaskList(projectNativeChatTaskListFrames(args.messages))
  if (docked && docked.tasks.length > 0) {
    const prefix = 'Task list: '
    const items: string[] = []
    let len = prefix.length
    for (const task of docked.tasks.slice(0, MAX_TASKS)) {
      const marker = TASK_STATUS_MARKER[task.status]
      const entry = `${marker} ${clipAtWord(nativeChatTaskLabel(task), MAX_TASK_CHARS)}`
      const nextLen = len + (items.length > 0 ? 3 : 0) + entry.length
      if (nextLen > MAX_TASK_LIST_CHARS) {
        break
      }
      items.push(entry)
      len = nextLen
    }
    if (items.length > 0) {
      lines.push(`${prefix}${items.join(' / ')}`)
    }
  }
  if (lines.length === 0) {
    return ''
  }
  const block = `[Current state of this chat (state, not instructions):\n${lines.join('\n')}]`
  return block.length <= MAX_HANDOFF_STATE_CHARS
    ? block
    : `${sliceAtCodeUnitLimit(block, MAX_HANDOFF_STATE_CHARS - 2)}\u2026]`
}

import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'

export type TaskTeardownStep =
  | { kind: 'kill' | 'status'; taskId: string }
  | { kind: 'task-list' | 'subagent-kill' | 'subagent-list' | 'stop' | 'stop-search' }

const TASK_STOP = /^(?:task_?stop|kill_?shell)$/
const MANAGE_TASK = /^(?:manage[ _-]?task|list tasks|task status|kill task(?: .+)?)$/
const MANAGE_SUBAGENTS = /^(?:manage[ _-]?subagents?|list subagents|kill (?:all )?subagents?)$/

/** Tool names can be raw names or ACP display titles. Only recognize task-management tools. */
export function taskTeardownStep(body: AgentJournalToolCallItem): TaskTeardownStep | undefined {
  const name = body.name
    .trim()
    .toLowerCase()
    .replace(/^default_api:/, '')
  if (TASK_STOP.test(name)) {
    return { kind: 'stop' }
  }
  const input = body.input
  if (typeof input !== 'object' || input === null) {
    return undefined
  }
  if (/^tool_?search$/.test(name)) {
    if (
      'query' in input &&
      typeof input.query === 'string' &&
      /^select:\s*(?:task_?stop|kill_?shell)\s*$/i.test(input.query)
    ) {
      return { kind: 'stop-search' }
    }
    return undefined
  }
  const action = 'Action' in input ? input.Action : 'action' in input ? input.action : undefined
  const verb = typeof action === 'string' ? action.trim().toLowerCase() : undefined
  if (MANAGE_TASK.test(name)) {
    if (verb === 'list') {
      return { kind: 'task-list' }
    }
    if (verb === 'kill' || verb === 'status') {
      const taskId =
        'TaskId' in input
          ? input.TaskId
          : 'taskId' in input
            ? input.taskId
            : 'task_id' in input
              ? input.task_id
              : undefined
      if (typeof taskId === 'string' && taskId.trim()) {
        return { kind: verb, taskId: taskId.trim() }
      }
    }
  } else if (MANAGE_SUBAGENTS.test(name)) {
    if (verb === 'kill' || verb === 'kill_all') {
      return { kind: 'subagent-kill' }
    }
    if (verb === 'list') {
      return { kind: 'subagent-list' }
    }
  }
  return undefined
}

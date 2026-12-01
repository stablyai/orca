import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'

export type TaskTeardownStep =
  | { family: 'task'; kind: 'kill'; taskId: string }
  | { family: 'task'; kind: 'lookup'; taskId?: string }
  | { family: 'subagent' | 'stop'; kind: 'kill' | 'lookup'; taskId?: never }

const TASK_STOP = /^(?:task_?stop|kill_?shell)$/
const MANAGE_TASK = /^(?:manage[ _-]?task|list tasks|task status|kill task(?: .+)?)$/
const MANAGE_SUBAGENTS = /^(?:manage[ _-]?subagents?|list subagents|kill (?:all )?subagents?)$/

/** Tool names can be raw names or ACP display titles. Only recognize task-management tools. */
function taskTeardownStep(body: AgentJournalToolCallItem): TaskTeardownStep | undefined {
  const name = body.name
    .trim()
    .toLowerCase()
    .replace(/^default_api:/, '')
  if (TASK_STOP.test(name)) {
    return { family: 'stop', kind: 'kill' }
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
      return { family: 'stop', kind: 'lookup' }
    }
    return undefined
  }
  const action = 'Action' in input ? input.Action : 'action' in input ? input.action : undefined
  const verb = typeof action === 'string' ? action.trim().toLowerCase() : undefined
  if (MANAGE_TASK.test(name)) {
    if (verb === 'list') {
      return { family: 'task', kind: 'lookup' }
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
        return { family: 'task', kind: verb === 'kill' ? 'kill' : 'lookup', taskId: taskId.trim() }
      }
    }
  } else if (MANAGE_SUBAGENTS.test(name)) {
    if (verb === 'kill' || verb === 'kill_all') {
      return { family: 'subagent', kind: 'kill' }
    }
    if (verb === 'list') {
      return { family: 'subagent', kind: 'lookup' }
    }
  }
  return undefined
}

/** Cross lookups only when the scan finds a teardown in the same tool family. */
export function extendTaskTeardown(
  suffix: TaskTeardownStep | undefined,
  body: AgentJournalToolCallItem
): TaskTeardownStep | undefined {
  const step = taskTeardownStep(body)
  if (!step) {
    return undefined
  }
  if (suffix?.kind === 'lookup') {
    if (
      suffix.family !== step.family ||
      (suffix.taskId && step.taskId && suffix.taskId !== step.taskId)
    ) {
      return undefined
    }
    return step.kind === 'kill' || !suffix.taskId ? step : suffix
  }
  if (step.kind === 'kill') {
    return step
  }
  if (suffix?.family === step.family) {
    return suffix
  }
  // A deferred tool search is only preparatory. A list or status can verify a stop after it.
  return step.family === 'stop' ? undefined : step
}

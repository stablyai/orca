import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'

type TaskTeardownTool = Pick<
  AgentJournalToolCallItem,
  'name' | 'input' | 'exitCode' | 'mcpIdentity'
> &
  Partial<Pick<AgentJournalToolCallItem, 'state'>>

type TaskTeardownStep =
  | { family: 'task'; kind: 'kill'; taskId: string }
  | { family: 'task'; kind: 'lookup'; taskId?: string }
  | { family: 'subagent' | 'stop'; kind: 'kill' | 'lookup'; taskId?: never }

export type TaskTeardownSuffix = {
  kind: 'kill' | 'lookup'
  taskKilled: Set<string>
  taskAwaitingKill: Set<string>
  taskLookup: boolean
  subagentKill: boolean
  subagentLookup: boolean
  stopKill: boolean
}

const TASK_STOP = /^(?:task_?stop|kill_?shell)$/
const MANAGE_TASK = /^(?:manage[ _-]?task|list tasks|task status(?:[: ].+)?|kill task(?:[: ].+)?)$/
const MANAGE_SUBAGENTS =
  /^(?:manage[ _-]?subagents?|list subagents|kill (?:all )?subagents?(?:[: ].+)?)$/

function completedToolCall(body: TaskTeardownTool): boolean {
  return (
    body.state === 'completed' &&
    (body.exitCode === undefined || body.exitCode === 0) &&
    body.mcpIdentity === undefined
  )
}

/** Recognizes completed background-task teardown calls across raw tool names and ACP titles. */
function taskTeardownStep(body: TaskTeardownTool): TaskTeardownStep | undefined {
  if (!completedToolCall(body)) {
    return undefined
  }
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
    return 'query' in input &&
      typeof input.query === 'string' &&
      /^select:\s*(?:task_?stop|kill_?shell)\s*$/i.test(input.query)
      ? { family: 'stop', kind: 'lookup' }
      : undefined
  }
  const action = 'Action' in input ? input.Action : 'action' in input ? input.action : undefined
  const verb = typeof action === 'string' ? action.trim().toLowerCase() : undefined
  if (MANAGE_TASK.test(name)) {
    if (verb === 'list') {
      return { family: 'task', kind: 'lookup' }
    }
    if (verb === 'kill' || verb === 'status') {
      const rawTaskId =
        'TaskId' in input
          ? input.TaskId
          : 'taskId' in input
            ? input.taskId
            : 'task_id' in input
              ? input.task_id
              : undefined
      const taskId =
        typeof rawTaskId === 'string' && rawTaskId.trim() ? rawTaskId.trim() : undefined
      return taskId
        ? { family: 'task', kind: verb === 'kill' ? 'kill' : 'lookup', taskId }
        : undefined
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

/** Extends a trailing teardown suffix backward; lookups only count when paired with a kill in their family. */
export function extendTaskTeardown(
  suffix: TaskTeardownSuffix | undefined,
  body: TaskTeardownTool
): TaskTeardownSuffix | undefined {
  const step = taskTeardownStep(body)
  if (!step) {
    return undefined
  }
  const state: TaskTeardownSuffix = suffix ?? {
    kind: 'lookup',
    taskKilled: new Set(),
    taskAwaitingKill: new Set(),
    taskLookup: false,
    subagentKill: false,
    subagentLookup: false,
    stopKill: false
  }
  if (step.family === 'task') {
    if (step.kind === 'kill') {
      state.taskKilled.add(step.taskId)
      state.taskAwaitingKill.delete(step.taskId)
    } else if (step.taskId) {
      if (!state.taskKilled.has(step.taskId)) {
        state.taskAwaitingKill.add(step.taskId)
      }
    } else {
      state.taskLookup = true
    }
  } else if (step.family === 'subagent') {
    if (step.kind === 'kill') {
      state.subagentKill = true
    } else {
      state.subagentLookup = true
    }
  } else if (step.kind === 'kill') {
    state.stopKill = true
  } else if (!state.stopKill) {
    // ToolSearch only prepares a later TaskStop/KillShell, never trails one.
    return undefined
  }
  const hasKill = state.taskKilled.size > 0 || state.subagentKill || state.stopKill
  const lookupsPaired =
    state.taskAwaitingKill.size === 0 &&
    (!state.taskLookup || state.taskKilled.size > 0) &&
    (!state.subagentLookup || state.subagentKill)
  state.kind = hasKill && lookupsPaired ? 'kill' : 'lookup'
  return state
}

export function isCompletedTaskTeardown(calls: readonly TaskTeardownTool[]): boolean {
  let suffix: TaskTeardownSuffix | undefined
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    suffix = extendTaskTeardown(suffix, calls[index]!)
    if (!suffix) {
      return false
    }
  }
  return suffix?.kind === 'kill'
}

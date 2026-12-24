export {
  applyNativeChatTaskListCall,
  nativeChatTaskListTool,
  nativeChatTaskStatus,
  normalizeNativeChatTaskList,
  readNativeChatTaskListCall
} from './native-chat-task-list-call'

export type NativeChatTaskStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'skipped'
  | 'failed'
export type NativeChatTask = {
  content: string
  status: NativeChatTaskStatus
  activeForm?: string
}
export type NativeChatTaskList = {
  tasks: NativeChatTask[]
  explanation?: string
  planId?: string
}
export type NativeChatTaskChange = {
  kind:
    | 'added'
    | 'removed'
    | 'started'
    | 'completed'
    | 'cancelled'
    | 'skipped'
    | 'failed'
    | 'pending'
    | 'updated'
  task: NativeChatTask
}
export type NativeChatTaskListTool = 'todowrite' | 'update_plan'

/** Shared task copy for desktop translations and direct mobile rendering. */
export const NATIVE_CHAT_TASK_LIST_COPY = {
  title: 'Tasks',
  completed: 'Completed',
  inProgress: 'In progress',
  pending: 'Pending',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
  failed: 'Failed',
  empty: 'No tasks',
  progress: '{{completed}} of {{total}} tasks completed',
  added: 'Added {{task}}',
  removed: 'Removed {{task}}',
  started: 'Started {{task}}',
  finished: 'Completed {{task}}',
  skippedTask: 'Skipped {{task}}',
  failedTask: 'Failed {{task}}',
  reset: 'Marked pending: {{task}}',
  updated: 'Updated {{task}}',
  cancelledTask: 'Cancelled {{task}}',
  unchanged: 'Tasks unchanged',
  showAll: 'Full task list'
} as const

export type NativeChatTaskChangeCopyKey =
  | 'added'
  | 'removed'
  | 'started'
  | 'finished'
  | 'skippedTask'
  | 'failedTask'
  | 'reset'
  | 'updated'
  | 'cancelledTask'

/** Which sentence a change reads as, and the task it names. */
export function nativeChatTaskChangeWords(change: NativeChatTaskChange): {
  key: NativeChatTaskChangeCopyKey
  task: string
} {
  switch (change.kind) {
    case 'added':
    case 'removed':
    case 'started':
      return { key: change.kind, task: change.task.content }
    case 'completed':
      return { key: 'finished', task: change.task.content }
    case 'skipped':
      return { key: 'skippedTask', task: change.task.content }
    case 'failed':
      return { key: 'failedTask', task: change.task.content }
    case 'pending':
      return { key: 'reset', task: change.task.content }
    case 'updated':
      return { key: 'updated', task: nativeChatTaskLabel(change.task) }
    case 'cancelled':
      return { key: 'cancelledTask', task: change.task.content }
  }
}

export function nativeChatCompletedTaskCount(list: NativeChatTaskList): number {
  return list.tasks.filter((task) => task.status === 'completed').length
}

/** Content plus occurrence is the only identity the providers give these entries. */
export function occurrenceKeyed<T>(
  items: readonly T[],
  content: (item: T) => string
): [T, string][] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const signature = content(item)
    const occurrence = seen.get(signature) ?? 0
    seen.set(signature, occurrence + 1)
    return [item, `${signature}:${occurrence}`]
  })
}

export function nativeChatTaskLabel(task: NativeChatTask): string {
  return task.status === 'in_progress' && task.activeForm ? task.activeForm : task.content
}

const STATUS_CHANGE_KIND: Record<NativeChatTaskStatus, NativeChatTaskChange['kind']> = {
  completed: 'completed',
  in_progress: 'started',
  cancelled: 'cancelled',
  skipped: 'skipped',
  failed: 'failed',
  pending: 'pending'
}

/** Content plus occurrence is the only identity the providers give these entries. */
export function diffNativeChatTaskLists(
  previous: NativeChatTaskList,
  current: NativeChatTaskList
): NativeChatTaskChange[] {
  const byContent = new Map<string, NativeChatTask[]>()
  for (const task of previous.tasks) {
    const matches = byContent.get(task.content)
    if (matches) {
      matches.push(task)
    } else {
      byContent.set(task.content, [task])
    }
  }
  const occurrences = new Map<string, number>()
  const consumed = new Set<NativeChatTask>()
  const changes: NativeChatTaskChange[] = []
  for (const task of current.tasks) {
    const occurrence = occurrences.get(task.content) ?? 0
    occurrences.set(task.content, occurrence + 1)
    const before = byContent.get(task.content)?.[occurrence]
    if (!before) {
      changes.push({ kind: 'added', task })
      continue
    }
    consumed.add(before)
    if (before.status !== task.status) {
      changes.push({ kind: STATUS_CHANGE_KIND[task.status], task })
    } else if (before.activeForm !== task.activeForm) {
      changes.push({ kind: 'updated', task })
    }
  }
  for (const task of previous.tasks) {
    if (!consumed.has(task)) {
      changes.push({ kind: 'removed', task })
    }
  }
  return changes
}

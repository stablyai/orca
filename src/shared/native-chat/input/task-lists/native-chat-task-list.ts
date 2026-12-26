import type { NativeChatToolCallBlock } from '../../native-chat-types'
import { asPlainRecord } from '../../../validation/plain-record'

export const shortenedTaskListCalls = new WeakSet<NativeChatToolCallBlock>()

export type NativeChatTaskStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed'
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
  kind: 'added' | 'removed' | 'started' | 'completed' | 'skipped' | 'failed' | 'pending' | 'updated'
  task: NativeChatTask
}
export type NativeChatTaskListTool = 'todowrite' | 'update_plan'

type TaskListFormat =
  | { tool: 'todowrite'; entries: 'todos'; label: 'content' }
  | { tool: 'update_plan'; entries: 'plan'; label: 'step' }
  | { tool: 'update_plan'; entries: 'steps'; label: 'title' }

const TASK_LIST_FORMATS = new Map<string, TaskListFormat>([
  ['todowrite', { tool: 'todowrite', entries: 'todos', label: 'content' }],
  ['todo_write', { tool: 'todowrite', entries: 'todos', label: 'content' }],
  ['update_plan', { tool: 'update_plan', entries: 'plan', label: 'step' }],
  ['update_steps', { tool: 'update_plan', entries: 'steps', label: 'title' }]
])

const taskListFormat = (name: string): TaskListFormat | null =>
  TASK_LIST_FORMATS.get(name.trim().toLowerCase()) ?? null

export function nativeChatTaskListTool(
  name: string,
  input?: unknown
): NativeChatTaskListTool | null {
  const format = taskListFormat(name)
  if (format && input !== undefined && isDshTodoWriteName(name) && !dshTodoInput(input)) {
    return null
  }
  return format?.tool ?? null
}

export function isDshTodoWriteName(name: string): boolean {
  return name.trim().toLowerCase() === 'todo_write'
}

function taskInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'string') {
    return asPlainRecord(input)
  }
  try {
    return asPlainRecord(JSON.parse(input))
  } catch {
    return null
  }
}

// DSH writes only {content, status}. Grok's same-named tool merges by id even without a merge flag.
export function dshTodoInput(input: unknown): Record<string, unknown> | null {
  const value = taskInput(input)
  if (!value || !Array.isArray(value.todos) || Object.keys(value).length !== 1) {
    return null
  }
  for (const entry of value.todos) {
    const task = asPlainRecord(entry)
    if (
      !task ||
      !nonemptyString(task.content) ||
      (task.status !== 'pending' && task.status !== 'in_progress' && task.status !== 'completed') ||
      Object.keys(task).length !== 2
    ) {
      return null
    }
  }
  return value
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseTaskStatus(status: unknown, format: TaskListFormat): NativeChatTaskStatus {
  if (status === 'in_progress' || (format.tool === 'update_plan' && status === 'inProgress')) {
    return 'in_progress'
  }
  if (status === 'completed' || (format.entries === 'steps' && status === 'done')) {
    return 'completed'
  }
  if (format.entries === 'steps' && (status === 'skipped' || status === 'failed')) {
    return status
  }
  return 'pending'
}

export function normalizeNativeChatTaskList(
  name: string,
  input: unknown
): NativeChatTaskList | null {
  const format = taskListFormat(name)
  if (!format) {
    return null
  }
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      return null
    }
  }
  const value = isDshTodoWriteName(name) ? dshTodoInput(input) : asPlainRecord(input)
  let entries: unknown = value?.[format.entries]
  // Antigravity transcripts can store `steps` as JSON-encoded text.
  if (format.entries === 'steps' && typeof entries === 'string') {
    try {
      entries = JSON.parse(entries)
    } catch {
      return null
    }
  }
  if (!Array.isArray(entries)) {
    return null
  }
  const tasks: NativeChatTask[] = []
  for (const entry of entries) {
    const item = asPlainRecord(entry)
    const content = nonemptyString(item?.[format.label])
    if (!item || !content) {
      continue
    }
    const status = parseTaskStatus(item.status, format)
    const activeForm = format.tool === 'todowrite' ? nonemptyString(item.activeForm) : undefined
    tasks.push({ content, status, ...(activeForm ? { activeForm } : {}) })
  }
  if (entries.length > 0 && tasks.length === 0) {
    return null
  }
  const explanation = format.tool === 'update_plan' ? nonemptyString(value?.explanation) : undefined
  const planId = format.entries === 'steps' ? nonemptyString(value?.planId) : undefined
  return {
    tasks,
    ...(explanation ? { explanation } : {}),
    ...(planId ? { planId } : {})
  }
}

export type NativeChatTaskChangeCopyKey =
  | 'added'
  | 'removed'
  | 'started'
  | 'finished'
  | 'skippedTask'
  | 'failedTask'
  | 'reset'
  | 'updated'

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

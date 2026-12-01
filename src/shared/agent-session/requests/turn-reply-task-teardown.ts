import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'
import { isCommandToolName } from '../../native-chat/tools/native-chat-tool-activity'

export type TeardownFamily = 'task' | 'subagent' | 'tool-stop' | 'any-manage'
export type TaskTeardownMatch = { role: 'kill' | 'lookup'; family: TeardownFamily }

const TASK_STOP_TOOL_NAMES: ReadonlySet<string> = new Set([
  'taskstop',
  'task_stop',
  'killshell',
  'kill_shell'
])
const TOOL_SEARCH_NAMES: ReadonlySet<string> = new Set(['toolsearch', 'tool_search'])
const TASK_STOP_QUERY = /\b(?:task_?stop|kill_?shell)\b/i
const MANAGE_TASK_NAME = /^manage[\s_-]?task\b/i
const MANAGE_SUBAGENTS_NAME = /^manage[\s_-]?subagents?\b/i
const MANAGE_TASK_KEYS: ReadonlySet<string> = new Set(['action', 'taskid', 'task_id'])
const MANAGE_SUBAGENTS_KEYS: ReadonlySet<string> = new Set([
  'action',
  'conversationids',
  'conversation_ids'
])

function inputEntries(input: unknown): [string, unknown][] | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? Object.entries(input)
    : null
}

function readField(entries: readonly [string, unknown][], keys: readonly string[]): unknown {
  for (const key of keys) {
    const match = entries.find(([entryKey]) => entryKey === key)
    if (match !== undefined) {
      return match[1]
    }
  }
  return undefined
}

function readLowerString(
  entries: readonly [string, unknown][],
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = readField(entries, [key])
    if (typeof value === 'string' && value.trim()) {
      return value.trim().toLowerCase()
    }
  }
  return undefined
}

function hasOnlyKeys(entries: readonly [string, unknown][], allowed: ReadonlySet<string>): boolean {
  return entries.length > 0 && entries.every(([key]) => allowed.has(key.toLowerCase()))
}

function isNonEmptyStringArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === 'string' && entry.trim().length > 0)
  )
}

/** Whether a lookup matches the active trailing teardown family. */
export function lookupMatchesTeardown(
  lookupFamily: TeardownFamily,
  activeFamily: TeardownFamily | null
): boolean {
  if (activeFamily === null) {
    return false
  }
  if (lookupFamily === activeFamily) {
    return true
  }
  return lookupFamily === 'any-manage' && (activeFamily === 'task' || activeFamily === 'subagent')
}

/** Background-task teardown (`kill`) and its immediate lookups (`list`/`status`), which clean up
 *  orphaned background work inside the same open turn rather than starting new work. */
export function taskTeardownRole(body: AgentJournalToolCallItem): TaskTeardownMatch | null {
  const name = body.name.trim().replace(/^default_api:/i, '')
  const lower = name.toLowerCase()
  if (TASK_STOP_TOOL_NAMES.has(lower)) {
    return { role: 'kill', family: 'tool-stop' }
  }
  const entries = inputEntries(body.input)
  if (!entries) {
    return null
  }
  if (TOOL_SEARCH_NAMES.has(lower)) {
    const query = readLowerString(entries, ['query'])
    return query && TASK_STOP_QUERY.test(query) ? { role: 'lookup', family: 'tool-stop' } : null
  }
  const action = readLowerString(entries, ['Action', 'action'])
  if (!action) {
    return null
  }
  if (MANAGE_TASK_NAME.test(name)) {
    return action === 'kill'
      ? { role: 'kill', family: 'task' }
      : action === 'list' || action === 'status'
        ? { role: 'lookup', family: 'task' }
        : null
  }
  if (MANAGE_SUBAGENTS_NAME.test(name)) {
    return action === 'kill' || action === 'kill_all'
      ? { role: 'kill', family: 'subagent' }
      : action === 'list'
        ? { role: 'lookup', family: 'subagent' }
        : null
  }
  if (isCommandToolName(name)) {
    return null
  }
  // ACP servers may persist a formatted title or fallback kind (`other`) instead of the raw name.
  if (hasOnlyKeys(entries, MANAGE_TASK_KEYS)) {
    const hasTaskId = readLowerString(entries, ['TaskId', 'taskId', 'task_id']) !== undefined
    if (action === 'kill' && hasTaskId) {
      return { role: 'kill', family: 'task' }
    }
    if (action === 'status' && hasTaskId) {
      return { role: 'lookup', family: 'task' }
    }
    if (action === 'list') {
      const family = /\btasks?\b/i.test(name)
        ? 'task'
        : /\bsubagents?\b/i.test(name)
          ? 'subagent'
          : 'any-manage'
      return { role: 'lookup', family }
    }
  }
  if (hasOnlyKeys(entries, MANAGE_SUBAGENTS_KEYS)) {
    const ids = readField(entries, ['ConversationIds', 'conversationIds', 'conversation_ids'])
    if (action === 'kill' && isNonEmptyStringArray(ids)) {
      return { role: 'kill', family: 'subagent' }
    }
    if (action === 'kill_all') {
      return { role: 'kill', family: 'subagent' }
    }
  }
  return null
}

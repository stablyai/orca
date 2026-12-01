import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'
import { isCommandToolName } from '../../native-chat/tools/native-chat-tool-activity'
import { shellCommandOnlyReads } from './tool-call-side-effects'

export type TaskTeardownRole = 'kill' | 'lookup'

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
const WRAPPED_SHELL =
  /^(?:(?:\/usr|\/usr\/local|\/opt\/homebrew)?\/bin\/)?(?:ba|z)?sh[ \t]+-l?c[ \t]+'((?:[^']|'\\'')*)'$/
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const ORCA_BINARY =
  /^(?:(?:.*[/\\])?orca(?:\.(?:exe|cmd|bat))?|\$\{?ORCA_CLI_COMMAND(?::-[^}]*)?\}?)$/i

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

/** Splits a shell line into unquoted command segments without splitting inside quotes. */
function splitShellSegments(line: string): string[] {
  const segments: string[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      }
      continue
    }
    if (
      ch === '\\' &&
      (quote === '"' ||
        line[i + 1] === '"' ||
        line[i + 1] === "'" ||
        line[i + 1] === ';' ||
        line[i + 1] === '|')
    ) {
      i += 1
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === ';' || ch === '\n') {
      segments.push(line.slice(start, i))
      start = i + 1
    } else if (ch === '|') {
      segments.push(line.slice(start, i))
      if (line[i + 1] === '|') {
        i += 1
      }
      start = i + 1
    } else if (ch === '&' && line[i + 1] === '&') {
      segments.push(line.slice(start, i))
      i += 1
      start = i + 1
    } else if (
      ch === '&' &&
      line[i - 1] !== '>' &&
      line[i + 1] !== '>' &&
      line.slice(start, i).trim().length > 0
    ) {
      segments.push(line.slice(start, i))
      start = i + 1
    }
  }
  segments.push(line.slice(start))
  return segments
}

function shellWords(segment: string): string[] {
  const words: string[] = []
  let current = ''
  let inWord = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
        current += segment[i + 1]!
        i += 1
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      inWord = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inWord) {
        words.push(current)
        current = ''
        inWord = false
      }
      continue
    }
    current += ch
    inWord = true
  }
  if (inWord) {
    words.push(current)
  }
  return words
}

function segmentRunsBotReply(segment: string): boolean {
  const words = shellWords(segment)
  let index = 0
  while (index < words.length) {
    const word = words[index]!
    if (word === '&' || ENV_ASSIGNMENT.test(word)) {
      index += 1
      continue
    }
    if (word === 'env' || word === '/usr/bin/env') {
      index += 1
      while (index < words.length) {
        const arg = words[index]!
        if (arg === '--') {
          index += 1
          break
        }
        if (arg === '-u' || arg === '-C' || arg === '--unset' || arg === '--chdir') {
          index += 2
          continue
        }
        if (arg.startsWith('-') || ENV_ASSIGNMENT.test(arg)) {
          index += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  const binary = words[index]
  return (
    binary !== undefined &&
    ORCA_BINARY.test(binary) &&
    words[index + 1] === 'bot' &&
    words[index + 2] === 'reply'
  )
}

/** Whether a shell tool call executes `orca bot reply` (POSIX or PowerShell). */
export function isBotReplyCommand(body: AgentJournalToolCallItem): boolean {
  if (!isCommandToolName(body.name)) {
    return false
  }
  const entries = inputEntries(body.input)
  const command = entries ? readField(entries, ['command']) : undefined
  const raw = typeof command === 'string' ? command.trim() : ''
  if (!raw || shellCommandOnlyReads(raw)) {
    return false
  }
  const wrapped = WRAPPED_SHELL.exec(raw)
  const line = wrapped ? wrapped[1]!.replace(/'\\''/g, "'") : raw
  return splitShellSegments(line).some(segmentRunsBotReply)
}

/** Background-task teardown (`kill`) and its immediate lookups (`list`/`status`), which clean up
 *  orphaned background work inside the same open turn rather than starting new work. */
export function taskTeardownRole(body: AgentJournalToolCallItem): TaskTeardownRole | null {
  const name = body.name.trim().replace(/^default_api:/i, '')
  const lower = name.toLowerCase()
  if (TASK_STOP_TOOL_NAMES.has(lower)) {
    return 'kill'
  }
  const entries = inputEntries(body.input)
  if (!entries) {
    return null
  }
  if (TOOL_SEARCH_NAMES.has(lower)) {
    const query = readLowerString(entries, ['query'])
    return query && TASK_STOP_QUERY.test(query) ? 'lookup' : null
  }
  const action = readLowerString(entries, ['Action', 'action'])
  if (!action) {
    return null
  }
  if (MANAGE_TASK_NAME.test(name)) {
    return action === 'kill' ? 'kill' : action === 'list' || action === 'status' ? 'lookup' : null
  }
  if (MANAGE_SUBAGENTS_NAME.test(name)) {
    return action === 'kill' || action === 'kill_all' ? 'kill' : action === 'list' ? 'lookup' : null
  }
  if (isCommandToolName(name)) {
    return null
  }
  // ACP servers may persist a formatted title or fallback kind (`other`) instead of the raw name.
  if (hasOnlyKeys(entries, MANAGE_TASK_KEYS)) {
    const hasTaskId = readLowerString(entries, ['TaskId', 'taskId', 'task_id']) !== undefined
    if (action === 'kill' && hasTaskId) {
      return 'kill'
    }
    if (action === 'status' && hasTaskId) {
      return 'lookup'
    }
    if (action === 'list') {
      return 'lookup'
    }
  }
  if (hasOnlyKeys(entries, MANAGE_SUBAGENTS_KEYS)) {
    const ids = readField(entries, ['ConversationIds', 'conversationIds', 'conversation_ids'])
    if (action === 'kill' && isNonEmptyStringArray(ids)) {
      return 'kill'
    }
    if (action === 'kill_all') {
      return 'kill'
    }
    if (action === 'list') {
      return 'lookup'
    }
  }
  return null
}

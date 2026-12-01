import type {
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { addressedBotWords, isQuietBotResult } from '../../bot-quiet-result'
import { isCommandToolName } from '../../native-chat/tools/native-chat-tool-activity'

type TaskTeardownRole = 'kill' | 'lookup'

const TASK_STOP_TOOL_NAMES: ReadonlySet<string> = new Set([
  'taskstop',
  'task_stop',
  'killshell',
  'kill_shell'
])
const MANAGE_TASK_NAME = /^manage[\s_-]?task\b/i
const MANAGE_SUBAGENTS_NAME = /^manage[\s_-]?subagents?\b/i
const MANAGE_TASK_KEYS: ReadonlySet<string> = new Set(['action', 'taskid', 'task_id'])
const MANAGE_SUBAGENTS_KEYS: ReadonlySet<string> = new Set([
  'action',
  'conversationids',
  'conversation_ids'
])

function inputRecord(input: unknown): Record<string, unknown> | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null
}

function readLowerString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim().toLowerCase()
    }
  }
  return undefined
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(record)
  return keys.length > 0 && keys.every((key) => allowed.has(key.toLowerCase()))
}

function isNonEmptyStringArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === 'string' && entry.trim().length > 0)
  )
}

/** Background-task teardown (`kill`) and its immediate lookups (`list`/`status`), which clean up
 *  orphaned background work inside the same open turn rather than starting new work. */
function taskTeardownRole(body: AgentJournalToolCallItem): TaskTeardownRole | null {
  const name = body.name.trim().replace(/^default_api:/i, '')
  if (TASK_STOP_TOOL_NAMES.has(name.toLowerCase())) {
    return 'kill'
  }
  const input = inputRecord(body.input)
  if (!input) {
    return null
  }
  const action = readLowerString(input, ['Action', 'action'])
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
  if (hasOnlyKeys(input, MANAGE_TASK_KEYS)) {
    const hasTaskId = readLowerString(input, ['TaskId', 'taskId', 'task_id']) !== undefined
    if (action === 'kill' && hasTaskId) {
      return 'kill'
    }
    if (action === 'status' && hasTaskId) {
      return 'lookup'
    }
    if (action === 'list' && /\btasks?\b/i.test(name)) {
      return 'lookup'
    }
  }
  if (hasOnlyKeys(input, MANAGE_SUBAGENTS_KEYS)) {
    const ids = input.ConversationIds ?? input.conversationIds ?? input.conversation_ids
    if (action === 'kill' && isNonEmptyStringArray(ids)) {
      return 'kill'
    }
    if (action === 'kill_all' && /\bsubagents?\b/i.test(name)) {
      return 'kill'
    }
    if (action === 'list' && /\bsubagents?\b/i.test(name)) {
      return 'lookup'
    }
  }
  return null
}

/** A message that is only the quiet marker, however dressed: it says nothing to anyone. */
function quietOnly(said: string): boolean {
  return isQuietBotResult(said) && addressedBotWords(said) === null
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose. botProse: a bot's answer, all its root prose after the root agent's last tool call
 *  (text before a call was commentary; a child's calls and trailing background-task teardown run
 *  beside the answer) less quiet-only messages; the newest of those when nothing else was said, so
 *  the turn stays quiet. toolsRan: work inside the turn, a child's included, may have changed
 *  something (journalItemHasSideEffects); readers use it only for a turn with no answer, so once
 *  both answers are found it may stay false. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean } {
  let prose = ''
  const answer: string[] = []
  let quiet = ''
  let answered = false
  let inTeardown = false
  let seen = false
  let toolsRan = false
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.turnScope?.kind !== 'turn') {
      continue
    }
    if (item.turnScope.turnItemId !== turnItemId) {
      // The root agent runs one turn at a time: its row of another, past this turn's, is older.
      if (seen && isRootAgentJournalItem(item)) {
        break
      }
      continue
    }
    seen = true
    toolsRan ||= journalItemHasSideEffects(item.body)
    // A file edit recorded as a diff ends the commentary before it, like any tool call.
    if (item.body.kind === 'tool-call' || item.body.kind === 'diff') {
      if (isRootAgentJournalItem(item)) {
        const teardown =
          !answered && answer.length === 0 && item.body.kind === 'tool-call'
            ? taskTeardownRole(item.body)
            : null
        if (teardown === 'kill') {
          inTeardown = true
        } else if (teardown !== 'lookup' || !inTeardown) {
          answered = true
          inTeardown = false
        }
      }
    } else if (!prose || !answered) {
      const said = rootAssistantProse(item)
      if (said.trim()) {
        prose ||= said
        if (!answered && quietOnly(said)) {
          quiet ||= said
        } else if (!answered) {
          inTeardown = false
          // An earlier part's marker goes here; the last part's is the reader's, by its quiet rule.
          answer.push((answer.length === 0 ? said : (addressedBotWords(said) ?? said)).trim())
        }
      }
    }
    // Every answer is known: nothing earlier changes it, and an answered turn's toolsRan is unread.
    if (answered && prose && (toolsRan || answer.length > 0 || quiet)) {
      break
    }
  }
  return { prose, botProse: answer.toReversed().join('\n\n') || quiet, toolsRan }
}

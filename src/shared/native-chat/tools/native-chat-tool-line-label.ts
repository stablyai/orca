import { nativeChatCommandLanguage } from './native-chat-command-language'
import { isNativeChatFileCountPath } from './native-chat-edit-patch-files'
import { nativeChatToolCategory } from './native-chat-tool-icon'
import {
  nativeChatFullCommand,
  nativeChatPlainCommandInput,
  nativeChatToolInputText
} from './native-chat-tool-input-text'
import {
  createToolInputDisplay,
  normalizeToolInput,
  summarizeToolInput
} from './native-chat-tool-summary'
import type { NativeChatToolCallBlock, NativeChatToolResultBlock } from '../native-chat-types'

/** Shared desktop/mobile tool verbs; desktop translates the English record. */
export const NATIVE_CHAT_TOOL_ROW_VERB_COPY = {
  running: 'Running',
  ran: 'Ran',
  reading: 'Reading',
  read: 'Read',
  triedRead: 'Tried to read',
  editing: 'Editing',
  edited: 'Edited',
  triedEdit: 'Tried to edit',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  subagent: 'Subagent',
  searching: 'Searching',
  searched: 'Searched',
  triedSearch: 'Tried to search',
  listing: 'Listing',
  listed: 'Listed',
  triedList: 'Tried to list',
  fetching: 'Fetching',
  fetched: 'Fetched',
  triedFetch: 'Tried to fetch',
  searchingWeb: 'Searching the web',
  searchedWeb: 'Searched the web',
  triedSearchWeb: 'Tried to search the web',
  plan: 'Updated the plan',
  task: 'Task',
  scheduled: 'Scheduled'
} as const

export type NativeChatToolRowVerb = keyof typeof NATIVE_CHAT_TOOL_ROW_VERB_COPY

export type NativeChatToolLineLabel = {
  verb: NativeChatToolRowVerb | null
  target: string
  title: string
  command: boolean
  filePath: string | null
  /** The whole command a command row ran; null when its input names none. */
  fullCommand: string | null
  /** The whole command, when the row had to shorten it. */
  commandDetail: string | null
  /** Grammar of `commandDetail`; null when the row holds no command text. */
  commandLanguage: string | null
}

function phaseVerb<T extends NativeChatToolRowVerb>(
  phase: { running: boolean; completed: boolean; failed: boolean },
  verbs: { running: T; completed: T; failed: T }
): T | null {
  if (phase.running) {
    return verbs.running
  }
  if (phase.completed) {
    return verbs.completed
  }
  return phase.failed ? verbs.failed : null
}

function isToolInputRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A task, goal or job call names an action or an id instead of prose: a row shows that, so its
 *  arguments never read as raw JSON. */
export function nativeChatToolTargetHint(input: unknown): string | null {
  const record = normalizeToolInput(input)
  if (!isToolInputRecord(record)) {
    return null
  }
  for (const key of ['task_id', 'job_id', 'goal_id'] as const) {
    const id = record[key]
    if (typeof id === 'string' && id.trim()) {
      return (
        id
          .trim()
          .split(/[\\/]/)
          .findLast((part) => part.length > 0) ?? id.trim()
      )
    }
  }
  // Gemini's MCP calls carry their own one-line summary.
  const summary = record.tool_summary
  if (typeof summary === 'string' && summary.trim()) {
    return summarizeToolInput(summary.trim())
  }
  for (const key of ['type_name', 'role', 'title', 'name', 'skill'] as const) {
    const text = record[key]
    if (typeof text === 'string' && text.trim()) {
      return text.trim()
    }
  }
  // A plan row names its last step: the one a reader is looking for.
  for (const key of ['steps', 'todos'] as const) {
    const step = lastStepTitle(record[key])
    if (step) {
      return step
    }
  }
  // A question row names what it asks, not the options below it.
  const question = lastStepTitle(record.questions)
  if (question) {
    return question
  }
  for (const key of ['action', 'status', 'objective', 'reason', 'prompt', 'description'] as const) {
    const text = record[key]
    if (typeof text === 'string' && text.trim()) {
      return summarizeToolInput(text.trim())
    }
  }
  return null
}

/** The title of a step list's last entry, or null for anything that is not one. */
function lastStepTitle(steps: unknown): string | null {
  if (!Array.isArray(steps) || steps.length === 0) {
    return null
  }
  const titles = steps.map((step) => {
    if (!isToolInputRecord(step)) {
      return null
    }
    const title = step.title ?? step.content ?? step.question ?? step.header
    return typeof title === 'string' && title.trim() ? title.trim() : null
  })
  return titles.every((title) => title !== null) ? (titles.at(-1) ?? null) : null
}

/** What a tool row says: the verb for its category and state, and the target it names. */
export function nativeChatToolLineLabel(
  call: NativeChatToolCallBlock,
  result?: NativeChatToolResultBlock
): NativeChatToolLineLabel {
  const display = createToolInputDisplay(call.input)
  const category = nativeChatToolCategory(call.name, call.mcpIdentity)
  const command = category === 'unknown'
  const running = call.state === 'running'
  const completed =
    call.state !== 'failed' &&
    !result?.isError &&
    (call.state === 'completed' || result !== undefined)
  const failed = call.state === 'failed' || result?.isError === true
  const phase = { running, completed, failed }
  let fullCommand: string | null = null
  let commandDetail: string | null = null
  let commandLanguage: string | null = null
  let verb: NativeChatToolRowVerb | null = null
  let target = display.label
  let title = display.filePath ?? target
  // Only reads/edits target files; Codex Diff’s N files summary names no openable path.
  const filePath =
    (category === 'read' || category === 'fileChange') &&
    display.filePath !== null &&
    !(call.name === 'Diff' && isNativeChatFileCountPath(display.filePath))
      ? display.filePath
      : null

  if (command) {
    fullCommand = nativeChatFullCommand(call.input)
    target =
      fullCommand === null
        ? (nativeChatToolTargetHint(call.input) ?? target)
        : summarizeToolInput(fullCommand)
    title = fullCommand ?? target
    if (fullCommand !== null) {
      commandLanguage = nativeChatCommandLanguage(call.name, call.input)
      const plainCommand = nativeChatPlainCommandInput(call.input)
      if (plainCommand?.trim() === fullCommand) {
        commandDetail = plainCommand === target ? null : plainCommand
      }
    }
    if (running) {
      verb = 'running'
    } else if (completed || result !== undefined || call.exitCode !== undefined) {
      verb = 'ran'
    }
  } else if (category === 'read' || category === 'fileChange') {
    const read = category === 'read'
    if (running) {
      verb = read ? 'reading' : 'editing'
    } else if (failed) {
      verb = read ? 'triedRead' : 'triedEdit'
    } else if (completed) {
      verb = read ? 'read' : 'edited'
    }
    target = filePath?.split(/[\\/]/).findLast((part) => part.length > 0) ?? target
  } else if (category === 'todoList') {
    const name = call.name.trim().toLowerCase()
    verb = name === 'schedule' ? 'scheduled' : name === 'manage_task' ? 'task' : 'plan'
    const goal =
      nativeChatToolInputText(call.input, 'plan') ??
      nativeChatToolInputText(call.input, 'title') ??
      nativeChatToolInputText(call.input, 'description')
    const shown = goal ?? nativeChatToolTargetHint(call.input)
    if (shown) {
      target = shown
      title = shown
    }
  } else if (category === 'subAgentActivity') {
    verb = 'subagent'
    target =
      nativeChatToolInputText(call.input, 'description') ??
      nativeChatToolTargetHint(call.input) ??
      target
    title = target
  } else if (category === 'search') {
    verb = phaseVerb(phase, { running: 'searching', completed: 'searched', failed: 'triedSearch' })
  } else if (category === 'listFiles') {
    verb = phaseVerb(phase, { running: 'listing', completed: 'listed', failed: 'triedList' })
  } else if (category === 'webSearch') {
    if (call.name.trim().toLowerCase() === 'webfetch') {
      const url = nativeChatToolInputText(call.input, 'url') ?? target
      target = url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '')
      title = url
      verb = phaseVerb(phase, { running: 'fetching', completed: 'fetched', failed: 'triedFetch' })
    } else {
      verb = phaseVerb(phase, {
        running: 'searchingWeb',
        completed: 'searchedWeb',
        failed: 'triedSearchWeb'
      })
    }
  } else {
    // Unclassified tools (MCP and plugin calls) still name themselves rather than their arguments.
    target = nativeChatToolTargetHint(call.input) ?? target
    title = target
  }
  return { verb, target, title, command, filePath, fullCommand, commandDetail, commandLanguage }
}

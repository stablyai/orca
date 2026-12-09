import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { firstMarkdownPlainLine } from '../../markdown/markdown-plain-line'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'
import { extractString } from '../../text/trimmed-string'
import { nativeChatCommandLanguage } from './native-chat-command-language'
import { isNativeChatFileCountPath } from './native-chat-edit-patch-files'
import { nativeChatToolCategory } from './native-chat-tool-icon'
import {
  nativeChatFullCommand,
  nativeChatPlainCommandInput,
  nativeChatToolInputText
} from './native-chat-tool-input-text'
import {
  createNormalizedToolInputDisplay,
  createToolInputDisplay,
  normalizeToolInput,
  summarizeToolInput
} from './native-chat-tool-summary'
import { MAX_TOOL_PREVIEW_LENGTH } from './native-chat-tool-preview-prefix'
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
  updatingPlan: 'Updating the plan',
  updatedPlan: 'Updated the plan',
  task: 'Task',
  scheduling: 'Scheduling',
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

const FINISHED_PLAN_STEP_STATUSES = new Set(['done', 'completed', 'skipped', 'failed'])

// Reuse parsed plan step across re-renders (e.g. result arrival or BotLookSteps) for immutable input objects.
const planStepByInput = new WeakMap<object, string | null>()

/** The titled step a plan update is on: the in-progress one, else the first unfinished one, or '' for a finished/empty list. */
function currentPlanStep(input: Record<string, unknown>): string | null {
  const cached = planStepByInput.get(input)
  if (cached !== undefined) {
    return cached
  }
  // Antigravity's transcript sends `steps` as the list's JSON text.
  const steps = normalizeToolInput(input.steps)
  let result: string | null = null
  if (Array.isArray(steps)) {
    let firstUnfinished: string | null = null
    for (const entry of steps) {
      if (!isRecord(entry)) {
        continue
      }
      const status = entry.status
      if (status === 'in_progress') {
        const title = extractString(entry.title)
        if (title !== null) {
          firstUnfinished = title
          break
        }
        continue
      }
      if (
        firstUnfinished === null &&
        (typeof status !== 'string' || !FINISHED_PLAN_STEP_STATUSES.has(status))
      ) {
        const title = extractString(entry.title)
        if (title !== null) {
          firstUnfinished = title
        }
      }
    }
    result = firstUnfinished ?? ''
  }
  planStepByInput.set(input, result)
  return result
}

function taskIdOrAction(input: Record<string, unknown>): string | null {
  const taskId = extractString(input.TaskId)
  return taskId ? getRuntimePathBasename(taskId) || taskId : extractString(input.Action)
}

// The row shows only the plan's opening words, so it reads only the plan's start, which also bounds the
// Markdown pass on a huge plan.
const PLAN_OPENING_SCAN_LIMIT = 1_000
// Lines that hold only Markdown structure: a code fence, a rule, an HTML tag or comment, a table row.
const PLAN_STRUCTURE_LINE = /^\s*(?:`{3,}|~{3,}|<|\||(?:[-*_]\s*){3,}$)/

/** The plan's first line of words as plain words, or '' when the input carries no plan (Grok). */
function planOpeningLine(input: Record<string, unknown>): string {
  return typeof input.plan === 'string'
    ? firstMarkdownPlainLine(input.plan.slice(0, PLAN_OPENING_SCAN_LIMIT), {
        skipLine: PLAN_STRUCTURE_LINE
      })
    : ''
}

/** A wrapper nests the real arguments one key down (`{"Arguments": {…}}`). */
function unwrapArguments(input: unknown): unknown {
  if (!isRecord(input)) {
    return input
  }
  const entries = Object.entries(input)
  const inner = entries.length === 1 && entries[0][0] === 'Arguments' ? entries[0][1] : null
  return isRecord(inner) ? inner : input
}

/** What a call says about itself when it names no path and no command: why it runs. */
function readableArgument(input: unknown): string | null {
  const envelope = unwrapArguments(input)
  if (!isRecord(envelope)) {
    return null
  }
  for (const key of ['toolSummary', 'thought', 'current_step']) {
    const text = envelope[key]
    if (typeof text === 'string' && text.trim()) {
      return summarizeToolInput(text.trim())
    }
  }
  return null
}

type NativeChatTaskRow = {
  running: NativeChatToolRowVerb
  completed: NativeChatToolRowVerb
  target: (input: Record<string, unknown>) => string | null
}

// Antigravity's plan, task and schedule tools name a step, a task or a prompt rather than prose.
const ANTIGRAVITY_TASK_ROWS = new Map<string, NativeChatTaskRow>([
  ['update_steps', { running: 'updatingPlan', completed: 'updatedPlan', target: currentPlanStep }],
  // agy and Qwen Code send the plan as Markdown in `plan`; Grok's input carries none.
  [
    'exit_plan_mode',
    { running: 'updatingPlan', completed: 'updatedPlan', target: planOpeningLine }
  ],
  ['manage_task', { running: 'task', completed: 'task', target: taskIdOrAction }],
  [
    'schedule',
    {
      running: 'scheduling',
      completed: 'scheduled',
      target: (input) => extractString(input.Prompt)
    }
  ]
])

// Claude's WebFetch and Antigravity's read_url_content fetch one URL rather than search.
const WEB_FETCH_ROW_WORDS = new Set(['webfetch', 'read_url_content'])

/** What a tool row says: the verb for its category and state, and the target it names. */
export function nativeChatToolLineLabel(
  call: NativeChatToolCallBlock,
  result?: NativeChatToolResultBlock
): NativeChatToolLineLabel {
  const category = nativeChatToolCategory(call.name, call.mcpIdentity)
  const command = category === 'unknown'
  const taskRow =
    category === 'mcpToolCall'
      ? undefined
      : ANTIGRAVITY_TASK_ROWS.get(call.name.trim().toLowerCase())
  const running = call.state === 'running'
  const completed =
    call.state !== 'failed' &&
    !result?.isError &&
    (call.state === 'completed' || result !== undefined)
  const failed = call.state === 'failed' || result?.isError === true

  if (taskRow) {
    const verb = running ? taskRow.running : completed ? taskRow.completed : null
    const input = normalizeToolInput(call.input)
    const taskTarget = isRecord(input) ? taskRow.target(input) : null
    if (taskTarget !== null) {
      const target = taskTarget ? clipAtWord(taskTarget, MAX_TOOL_PREVIEW_LENGTH) : ''
      return {
        verb,
        target,
        title: target,
        command: false,
        filePath: null,
        fullCommand: null,
        commandDetail: null,
        commandLanguage: null
      }
    }
    const fallback = createNormalizedToolInputDisplay(input)
    return {
      verb,
      target: fallback.label,
      title: fallback.filePath ?? fallback.label,
      command: false,
      filePath: null,
      fullCommand: null,
      commandDetail: null,
      commandLanguage: null
    }
  }

  const display = createToolInputDisplay(call.input)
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
    target = fullCommand === null ? target : summarizeToolInput(fullCommand)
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
    target = (filePath && getRuntimePathBasename(filePath)) || target
  } else if (category === 'subAgentActivity') {
    verb = 'subagent'
    target = nativeChatToolInputText(call.input, 'description') ?? target
    title = target
  } else if (category === 'search') {
    verb = phaseVerb(phase, { running: 'searching', completed: 'searched', failed: 'triedSearch' })
  } else if (category === 'listFiles') {
    verb = phaseVerb(phase, { running: 'listing', completed: 'listed', failed: 'triedList' })
  } else if (category === 'webSearch') {
    if (WEB_FETCH_ROW_WORDS.has(call.name.trim().toLowerCase())) {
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
  }
  // A call no branch rewrote still names itself: a wrapper's envelope or an MCP summary beats JSON.
  if (target === display.label) {
    target = readableArgument(call.input) ?? target
    title = target
  }
  return { verb, target, title, command, filePath, fullCommand, commandDetail, commandLanguage }
}

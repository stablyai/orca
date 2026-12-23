import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { nativeChatCommandLanguage } from './native-chat-command-language'
import { isNativeChatFileCountPath } from './native-chat-edit-patch-files'
import { nativeChatToolCategory } from './native-chat-tool-icon'
import { nativeChatCommandRow } from './native-chat-command-row'
import { nativeChatPlainCommandInput, nativeChatToolInputText } from './native-chat-tool-input-text'
import { createNormalizedToolInputDisplay, normalizeToolInput } from './native-chat-tool-summary'
import { ANTIGRAVITY_TASK_ROWS } from './native-chat-task-row'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'
import {
  ANTIGRAVITY_SUBAGENT_ROW_NAMES,
  withoutSerializedInput
} from './native-chat-subagent-tool-rows'
import { codemodeScriptPreview, isNativeChatCodemodeToolName } from './native-chat-codemode'
import { MAX_TOOL_PREVIEW_LENGTH } from './native-chat-tool-preview-prefix'
import { isCodexCollabToolRowName } from '../../agent-hook-listener/providers/codex/codex-collab-agent-tools'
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
  scheduled: 'Scheduled',
  checkingSubagents: 'Checking on subagents',
  checkedSubagents: 'Checked on subagents',
  stoppingSubagent: 'Stopping a subagent',
  stoppedSubagent: 'Stopped a subagent',
  stoppingSubagents: 'Stopping all subagents',
  stoppedSubagents: 'Stopped all subagents'
} as const

export type NativeChatToolRowVerb = keyof typeof NATIVE_CHAT_TOOL_ROW_VERB_COPY

export type NativeChatToolLineLabel = {
  verb: NativeChatToolRowVerb | null
  target: string
  title: string
  command: boolean
  /** `target` is the agent's description of the command, not the command. */
  described?: boolean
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

// Claude's WebFetch and Antigravity's read_url_content fetch one URL rather than search.
const WEB_FETCH_ROW_WORDS = new Set(['webfetch', 'read_url_content'])

/** What a tool row says: the verb for its category and state, and the target it names. */
export function nativeChatToolLineLabel(
  call: NativeChatToolCallBlock,
  result?: NativeChatToolResultBlock
): NativeChatToolLineLabel {
  if (isNativeChatCodemodeToolName(call.name)) {
    const running = call.state === 'running'
    const completed =
      call.state !== 'failed' &&
      !result?.isError &&
      (call.state === 'completed' || result !== undefined)
    const preview = codemodeScriptPreview(call.input)
    return {
      verb: running ? 'running' : completed ? 'ran' : null,
      target: preview,
      title: preview || 'codemode',
      command: false,
      filePath: null,
      fullCommand: null,
      commandDetail: null,
      commandLanguage: null
    }
  }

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
    const input = normalizeToolInput(call.input)
    const verbs = (isRecord(input) && taskRow.verbs?.(input)) || taskRow
    const verb = running ? verbs.running : completed ? verbs.completed : null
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
    const label = withoutSerializedInput(
      fallback.label,
      input,
      ANTIGRAVITY_SUBAGENT_ROW_NAMES.has(call.name.trim().toLowerCase())
    )
    return {
      verb,
      target: label,
      title: fallback.filePath ?? label,
      command: false,
      filePath: null,
      fullCommand: null,
      commandDetail: null,
      commandLanguage: null
    }
  }

  const input = normalizeToolInput(call.input)
  const display = createNormalizedToolInputDisplay(input)
  const phase = { running, completed, failed }
  let fullCommand: string | null = null
  let commandDetail: string | null = null
  let commandLanguage: string | null = null
  let verb: NativeChatToolRowVerb | null = null
  const quiet = category === 'subAgentActivity' || isCodexCollabToolRowName(call.name)
  let target = withoutSerializedInput(display.label, input, quiet)
  let described = command && target !== '' && target !== display.label
  let title = display.filePath ?? target
  // Only reads/edits target files; Codex Diff’s N files summary names no openable path.
  const filePath =
    (category === 'read' || category === 'fileChange') &&
    display.filePath !== null &&
    !(call.name === 'Diff' && isNativeChatFileCountPath(display.filePath))
      ? display.filePath
      : null

  if (command) {
    const row = nativeChatCommandRow(call.name, input)
    title = row?.command ?? target
    if (row !== null) {
      commandLanguage = nativeChatCommandLanguage(call.name, input)
      fullCommand = row.command
      target = row.text
      described = row.described
      commandDetail = row.detail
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
    target = nativeChatToolInputText(input, 'description') ?? target
    title = target
  } else if (category === 'search') {
    verb = phaseVerb(phase, { running: 'searching', completed: 'searched', failed: 'triedSearch' })
  } else if (category === 'listFiles') {
    verb = phaseVerb(phase, { running: 'listing', completed: 'listed', failed: 'triedList' })
  } else if (category === 'webSearch') {
    if (WEB_FETCH_ROW_WORDS.has(call.name.trim().toLowerCase())) {
      const url = nativeChatToolInputText(input, 'url') ?? target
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
  } else if (category === null) {
    // A generic call (e.g. an ACP title) that carries a command opens to it, not just its clipped preview.
    const plainCommand = nativeChatPlainCommandInput(input)?.trim()
    if (plainCommand && plainCommand !== target) {
      commandDetail = plainCommand
      title = plainCommand
    }
  }
  return {
    verb,
    target,
    title,
    command,
    described,
    filePath,
    fullCommand,
    commandDetail,
    commandLanguage
  }
}

// One task row's words for every transcript surface, so desktop and mobile report a task the same way.

import type { AgentListStatus } from '../../../agent-status/presentation/agent-list-status'
import type { BackgroundTaskSay } from '../../../agent-status/presentation/background-tasks/background-task-copy'
import {
  backgroundTaskStateReason,
  backgroundTaskStateWord,
  resolveBackgroundTaskName
} from '../../../agent-status/presentation/background-tasks/background-task-roster'
import {
  isSettledBackgroundTaskState,
  normalizeBackgroundTaskKind,
  normalizeBackgroundTaskState
} from '../../input/task-lists/native-chat-background-task-row'
import { formatContextTokenCount } from '../../native-chat-context-usage-summary'
import type { NativeChatBackgroundTaskBlock } from '../../native-chat-types'
import type { CopyTranslate } from '../../../i18n/english-translate'
import { nativeChatToolOutputText } from '../../tools/native-chat-tool-output'
import { formatNativeChatDuration } from './native-chat-turn-status'

/** Orca's ACP handoff names a backgrounded call's task by the call id and reports the call's output tail,
 * never a sentence; provider-reported tasks (Claude, Grok) carry their own ids. Only shell output is collapsed. */
function reportsCommandOutput(block: NativeChatBackgroundTaskBlock, kind: string): boolean {
  return kind === 'command' && block.parentToolUseId === block.taskId
}

/** Closing JSON/array punctuation alone says nothing about the result. */
const PUNCTUATION_ONLY = /^[\s[\]{}(),;]*$/

/** The last meaningful line, whitespace collapsed: where a command's result or error usually is. */
function lastOutputLine(output: string): string {
  const lines = output
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  // An all-punctuation result (`[]`, `{}`) is still a result, unlike no output.
  return lines.findLast((line) => !PUNCTUATION_ONLY.test(line)) ?? lines.at(-1) ?? ''
}

/** A one-line report that says how the command exited ("…failed with exit code 1", "…completed (exit code 0)"). */
const EXIT_CODE_REPORT = /^[^\n]*\bexit code:? ?(-?\d+)\b[^\n]*$/i

/** Read the host's durable task state, never the turn's: background work can outlive the turn that launched it. */
export function nativeChatBackgroundTaskRun(
  block: NativeChatBackgroundTaskBlock,
  say: BackgroundTaskSay,
  translate?: CopyTranslate
) {
  const kind = normalizeBackgroundTaskKind(block.kind)
  const state = normalizeBackgroundTaskState(block.state)
  // The durable task records a settled failure as blocked, so its reason ("failed") is the whole state.
  const failed = state === 'blocked'
  const dotState: AgentListStatus = failed ? 'failed' : state
  // Show fixed duration only after settlement; live time belongs to the ticking strip.
  const duration =
    isSettledBackgroundTaskState(state) &&
    block.startedAt !== undefined &&
    block.settledAt !== undefined
      ? formatNativeChatDuration(Math.max(0, (block.settledAt - block.startedAt) / 1000), translate)
      : null
  const stateWords = [
    failed ? null : backgroundTaskStateWord(state, say),
    backgroundTaskStateReason(state, say)
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
  const tokens = block.tokens === undefined ? null : formatContextTokenCount(block.tokens)
  const report = block.summary?.trim() || block.error?.trim() || null
  const commandOutput =
    report !== null && reportsCommandOutput(block, kind) ? nativeChatToolOutputText(report) : null
  const exitCodeMatch =
    kind === 'command' && commandOutput === null && report ? EXIT_CODE_REPORT.exec(report) : null
  return {
    kind,
    dotState,
    // Share naming with the live strip so one task cannot appear as two different tasks.
    label: resolveBackgroundTaskName({ id: block.taskId, kind, description: block.label }, say),
    status: [stateWords, tokens, duration].filter(Boolean).join(' · '),
    stateWords,
    tokens,
    duration,
    // Only from the provider's sentence: stdout may mention an exit code it did not have.
    exitCode: exitCodeMatch ? Number(exitCodeMatch[1]) : null,
    // Keep the provider's outcome sentence here because its duplicate is removed from the surrounding prose.
    sentence: commandOutput === null ? report : null,
    // Captured stdout stays behind a disclosure: inline it buries the turn under raw JSON and logs.
    commandOutput,
    commandOutputLastLine: commandOutput === null ? null : lastOutputLine(commandOutput),
    output: block.outputFile ? say('outputFile', { value0: block.outputFile }) : null
  }
}

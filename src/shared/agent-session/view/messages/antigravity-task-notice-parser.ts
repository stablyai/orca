// Header parsing, closing-tag scanning, and concise summary formatting for echoed Antigravity
// `<SYSTEM_MESSAGE>` background-task notices.

import { isQuietBotResult } from '../../../bot-quiet-result'

export const SYSTEM_MESSAGE_PREAMBLE =
  'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.'
export const SYSTEM_MESSAGE_OPEN = '<SYSTEM_MESSAGE>'
export const SYSTEM_MESSAGE_CLOSE = '</SYSTEM_MESSAGE>'

const INDENTED_CODE = /^(?:\t| {4})/
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})/
const MESSAGE_HEADER =
  /^\[Message\] (?:timestamp=\S+ )?sender=(\S+) (?:priority=\S+ )?content=(.+)$/
const TASK_RESULT_HEAD =
  /^Task id "([^"\r\n]+)" (finished|was canceled|was cancelled|failed|timed out)(?: with (?:result|error):([^\r\n]*)|\.)?$/
const TASK_SENDER = /^(?:[^\s/]+\/)?task-\d+$/
const STILL_RUNNING_HEAD = /^Background command is still running after (\d+[a-z]*):(?:\s|$)/
const TASKS_STOPPED_HEAD =
  /^\[Notice\] All your (?:subagents and )?background tasks have been stopped\b/
const DURATION_LINE = /^Duration:[ \t]*((?:\d+(?:\.\d+)?(?:ms|us|\u00b5s|ns|[hms]))+)[ \t]*$/
const EXIT_CODE_LINE = /^Command exited with code (-?\d+)\.?[ \t]*$/
const TIMED_OUT_LINE = /^Command timed out\b/
const CANCELED_LINE = /^Tool execution was canceled\.?[ \t]*$/
const LOG_LINE = /^Log:[ \t]*file:\/\//
const COMMAND_OUTPUT_LINE = /^Command output:[ \t]*$/
const OUTPUT_PREVIEW_PREFIX = "The tool's output was truncated due to being too long."
const OUTPUT_PREVIEW_HEADER = 'Here is a preview with the middle of the output truncated:'
const TRUNCATION_LINE =
  /^(?:\u2026 \(\d+ bytes\)|\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\])$/

export type TaskNoticeHeader =
  | {
      kind: 'task-result'
      verb: 'finished' | 'canceled' | 'failed' | 'timed-out'
      inlineDetail: string
    }
  | { kind: 'still-running'; after: string }
  | { kind: 'tasks-stopped' }

export function findNonBlank(lines: string[], from: number, bound: number, step: 1 | -1): number {
  for (let i = from; step > 0 ? i < bound : i >= bound; i += step) {
    if (lines[i]!.trim()) {
      return i
    }
  }
  return -1
}

export function nextFenceState(
  opener: string | undefined,
  line: string
): { opener: string | undefined; closed: boolean } {
  const match = FENCE_MARKER.exec(line)
  if (!match) {
    return { opener, closed: false }
  }
  const marker = match[1]!
  const suffix = line.slice(match[0].length)
  if (opener !== undefined) {
    const closes =
      /^[ \t]*$/.test(suffix) && marker[0] === opener[0] && marker.length >= opener.length
    return closes ? { opener: undefined, closed: true } : { opener, closed: false }
  }
  const opens = marker[0] === '~' || (marker[0] === '`' && !suffix.includes('`'))
  return { opener: opens ? marker : undefined, closed: false }
}

function closedFenceLines(lines: string[], start: number, limit: number): Uint8Array {
  const fenced = new Uint8Array(limit - start)
  let opener: string | undefined
  let fenceStart = start
  for (let i = start; i < limit; i++) {
    const prev = opener
    const next = nextFenceState(opener, lines[i]!)
    opener = next.opener
    if (next.closed) {
      // Unmatched openers inside command output leave the outer closing tag visible.
      fenced.fill(1, fenceStart - start, i - start + 1)
    } else if (prev === undefined && opener !== undefined) {
      fenceStart = i
    }
  }
  return fenced
}

export function matchesMarkerLine(
  line: string,
  marker: string,
  allowQuietPrefix: boolean
): boolean {
  if (INDENTED_CODE.test(line)) {
    return false
  }
  const trimmed = line.trim()
  if (trimmed === marker) {
    return true
  }
  if (!allowQuietPrefix || !trimmed.endsWith(marker)) {
    return false
  }
  const prefix = trimmed.slice(0, -marker.length).trimEnd()
  return prefix.length > 0 && isQuietBotResult(prefix)
}

function isCloseLine(line: string): boolean {
  if (INDENTED_CODE.test(line)) {
    return false
  }
  const trimmed = line.trim()
  if (!trimmed.startsWith(SYSTEM_MESSAGE_CLOSE)) {
    return false
  }
  const trailing = trimmed.slice(SYSTEM_MESSAGE_CLOSE.length).trim()
  return !trailing || trailing === 'model' || isQuietBotResult(trailing)
}

export function parseTaskNoticeHeader(line: string): TaskNoticeHeader | null {
  const envelope = MESSAGE_HEADER.exec(line.trimEnd())
  if (!envelope) {
    return null
  }
  const [, sender, content] = envelope
  const taskResult = TASK_RESULT_HEAD.exec(content!)
  if (taskResult && taskResult[1] === sender) {
    const rawVerb = taskResult[2]!
    const verb =
      rawVerb === 'was canceled' || rawVerb === 'was cancelled'
        ? 'canceled'
        : rawVerb === 'timed out'
          ? 'timed-out'
          : rawVerb === 'failed'
            ? 'failed'
            : 'finished'
    return { kind: 'task-result', verb, inlineDetail: taskResult[3]?.trim() ?? '' }
  }
  if (TASK_SENDER.test(sender!)) {
    const stillRunning = STILL_RUNNING_HEAD.exec(content!)
    if (stillRunning) {
      return { kind: 'still-running', after: stillRunning[1]! }
    }
  }
  return sender === 'system' && TASKS_STOPPED_HEAD.test(content!) ? { kind: 'tasks-stopped' } : null
}

function findUnfencedClose(
  lines: string[],
  bodyStart: number,
  limit: number
): { line: number; bodyEnd: number; truncated: boolean } | null {
  const fenced = closedFenceLines(lines, bodyStart, limit)
  let firstClose: number | null = null
  let sawCommandOutput = false
  let lastNonBlankText = ''
  for (let i = bodyStart; i < limit; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    const isFenced = fenced[i - bodyStart] !== 0
    if (!isFenced && isCloseLine(line)) {
      if (LOG_LINE.test(lastNonBlankText)) {
        return { line: i, bodyEnd: i, truncated: false }
      }
      if (firstClose === null) {
        firstClose = i
        if (!sawCommandOutput) {
          return { line: i, bodyEnd: i, truncated: false }
        }
      }
    }
    if (trimmed) {
      if (
        !isFenced &&
        firstClose === null &&
        (COMMAND_OUTPUT_LINE.test(trimmed) || trimmed.startsWith(OUTPUT_PREVIEW_PREFIX))
      ) {
        sawCommandOutput = true
      }
      lastNonBlankText = trimmed
    }
  }
  return firstClose !== null ? { line: firstClose, bodyEnd: firstClose, truncated: false } : null
}

export function scanTaskNoticeClose(
  lines: string[],
  bodyStart: number,
  searchLimit: number
): { line: number; bodyEnd: number; truncated: boolean } | null {
  const direct = findUnfencedClose(lines, bodyStart, searchLimit)
  if (direct) {
    return direct
  }
  // If an unclosed fence inside Command output paired with a fence in the trailing reply, retry bounded at the last close line.
  let lastRawClose = -1
  for (let i = searchLimit - 1; i >= bodyStart; i--) {
    if (isCloseLine(lines[i]!)) {
      lastRawClose = i
      break
    }
  }
  if (lastRawClose !== -1 && lastRawClose + 1 < searchLimit) {
    const bounded = findUnfencedClose(lines, bodyStart, lastRawClose + 1)
    if (bounded) {
      return bounded
    }
  }
  if (searchLimit === lines.length) {
    const last = findNonBlank(lines, lines.length - 1, bodyStart, -1)
    if (last !== -1 && TRUNCATION_LINE.test(lines[last]!.trim())) {
      return { line: lines.length - 1, bodyEnd: last, truncated: true }
    }
  }
  return null
}

export function summarizeTaskNotice(
  header: TaskNoticeHeader,
  lines: string[],
  bodyStart: number,
  bodyEnd: number
): string {
  if (header.kind === 'still-running') {
    return `Background command is still running after ${header.after}.`
  }
  if (header.kind === 'tasks-stopped') {
    return 'All background tasks were stopped.'
  }
  let duration: string | undefined
  let exitCode: string | undefined
  let timedOut = TIMED_OUT_LINE.test(header.inlineDetail)
  let canceled = CANCELED_LINE.test(header.inlineDetail)
  for (let i = bodyStart, inspected = 0; i < bodyEnd && inspected < 10; i++) {
    const trimmed = lines[i]!.trim()
    if (
      !trimmed ||
      trimmed.startsWith(OUTPUT_PREVIEW_PREFIX) ||
      trimmed === OUTPUT_PREVIEW_HEADER
    ) {
      continue
    }
    if (COMMAND_OUTPUT_LINE.test(trimmed) || LOG_LINE.test(trimmed)) {
      break
    }
    inspected++
    const dur = duration === undefined ? DURATION_LINE.exec(trimmed) : null
    if (dur) {
      duration = dur[1]!
      continue
    }
    const exit = exitCode === undefined ? EXIT_CODE_LINE.exec(trimmed) : null
    if (exit) {
      exitCode = exit[1]!
      continue
    }
    if (TIMED_OUT_LINE.test(trimmed)) {
      timedOut = true
    } else if (CANCELED_LINE.test(trimmed)) {
      canceled = true
    }
  }
  const status =
    header.verb === 'canceled' || canceled
      ? 'Background task was canceled'
      : header.verb === 'timed-out' || timedOut
        ? 'Background task timed out'
        : header.verb === 'failed'
          ? 'Background task failed'
          : 'Background task finished'
  const details = [duration, exitCode !== undefined ? `exit code ${exitCode}` : undefined].filter(
    Boolean
  )
  return details.length > 0 ? `${status} (${details.join(', ')}).` : `${status}.`
}

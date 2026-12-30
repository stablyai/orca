// Header parsing, closing-tag scanning, and summary formatting for Antigravity task notices.
import { isQuietBotResult } from '../../../bot-quiet-result'
export const SYSTEM_MESSAGE_PREAMBLE =
  'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.'
export const SYSTEM_MESSAGE_OPEN = '<SYSTEM_MESSAGE>'
export const SYSTEM_MESSAGE_CLOSE = '</SYSTEM_MESSAGE>'
export const REQUEST_OPEN = '<USER_REQUEST>'
export const REQUEST_CLOSE = '</USER_REQUEST>'
export const METADATA_OPEN = '<ADDITIONAL_METADATA>'
export const METADATA_CLOSE = '</ADDITIONAL_METADATA>'
export const MODEL_ROLE_LINE = /^ {0,3}model[ \t]*$/
export const USER_ROLE_LINE = /^ {0,3}user[ \t]*$/
export const INDENTED_CODE = /^(?: {4}| {0,3}\t)/
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})/
const MESSAGE_HEADER =
  /^\[Message\] (?:timestamp=\S+ )?sender=(\S+) (?:priority=(\S+) )?content=(.+)$/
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
const SUBAGENT_IDLE_HEAD = /^Subagent\s+[A-Za-z0-9-]+\s+has gone idle\./i
const SUBAGENT_SENDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const LOG_LINE = /^Log:[ \t]*file:\/\//
const COMMAND_OUTPUT_LINE = /^Command output:[ \t]*$/
const OUTPUT_PREVIEW_PREFIX = "The tool's output was truncated due to being too long."
const OUTPUT_PREVIEW_HEADER = 'Here is a preview with the middle of the output truncated:'
const TRUNCATION_LINE =
  /^(?:\u2026 \(\d+ bytes\)|\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\])$/
type TaskVerb = 'finished' | 'canceled' | 'failed' | 'timed-out'
export type TaskNoticeHeader =
  | { kind: 'task-result'; verb: TaskVerb; inlineDetail: string }
  | { kind: 'still-running'; after: string }
  | { kind: 'tasks-stopped' }
  | { kind: 'subagent-callback' }
export function findNonBlank(lines: string[], from: number, bound: number, step: 1 | -1): number {
  for (let i = from; step > 0 ? i < bound : i >= bound; i += step) {
    if (lines[i]!.trim()) {
      return i
    }
  }
  return -1
}
export function nextFenceState(opener: string | undefined, line: string) {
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
  return { opener: marker[0] === '~' || !suffix.includes('`') ? marker : undefined, closed: false }
}
function findFenceCloses(lines: string[], start: number, limit: number): Int32Array {
  const closeOf = new Int32Array(limit - start).fill(-1)
  for (let i = start, fenceStart = start, opener: string | undefined; i < limit; i++) {
    const prev = opener
    const next = nextFenceState(opener, lines[i]!)
    opener = next.opener
    if (next.closed) {
      // Unmatched openers inside command output leave the outer closing tag visible.
      closeOf.fill(i, fenceStart - start, i - start + 1)
    } else if (prev === undefined && opener !== undefined) {
      fenceStart = i
    }
  }
  return closeOf
}
export function matchesMarkerLine(
  line: string,
  marker: string,
  allowQuietPrefix: boolean
): boolean {
  const trimmed = INDENTED_CODE.test(line) ? '' : line.trim()
  if (trimmed === marker) {
    return true
  }
  const prefix =
    allowQuietPrefix && trimmed.endsWith(marker) ? trimmed.slice(0, -marker.length).trimEnd() : ''
  return prefix.length > 0 && isQuietBotResult(prefix)
}
export function closeLineTrailing(line: string): string | null {
  const trimmed = INDENTED_CODE.test(line) ? '' : line.trim()
  if (!trimmed.startsWith(SYSTEM_MESSAGE_CLOSE)) {
    return null
  }
  const trailing = trimmed.slice(SYSTEM_MESSAGE_CLOSE.length).trim()
  return !trailing || trailing === 'model' || isQuietBotResult(trailing) ? trailing : null
}
export function parseTaskNoticeHeader(line: string): TaskNoticeHeader | null {
  const envelope = MESSAGE_HEADER.exec(line.trimEnd())
  if (!envelope) {
    return null
  }
  const [, sender, priority, content] = envelope
  const taskResult = TASK_RESULT_HEAD.exec(content!)
  if (taskResult && taskResult[1] === sender) {
    const v = taskResult[2]!
    const verb =
      v === 'failed'
        ? 'failed'
        : v === 'timed out'
          ? 'timed-out'
          : v === 'finished'
            ? 'finished'
            : 'canceled'
    return { kind: 'task-result', verb, inlineDetail: taskResult[3]?.trim() ?? '' }
  }
  const stillRunning = TASK_SENDER.test(sender!) ? STILL_RUNNING_HEAD.exec(content!) : null
  if (stillRunning) {
    return { kind: 'still-running', after: stillRunning[1]! }
  }
  if (sender === 'system') {
    if (TASKS_STOPPED_HEAD.test(content!)) {
      return { kind: 'tasks-stopped' }
    }
    return SUBAGENT_IDLE_HEAD.test(content!) ? { kind: 'subagent-callback' } : null
  }
  const subagentSender = priority !== undefined || SUBAGENT_SENDER.test(sender!)
  return subagentSender && !TASK_SENDER.test(sender!) ? { kind: 'subagent-callback' } : null
}
const makeClose = (line: number, endedWithModel = false, truncated = false, bodyEnd = line) => ({
  line,
  bodyEnd,
  truncated,
  endedWithModel
})
function findUnfencedClose(lines: string[], bodyStart: number, limit: number) {
  const closeOf = findFenceCloses(lines, bodyStart, limit)
  let firstClose: number | null = null
  let sawCommandOutput = false
  let lastNonBlankText = ''
  for (let i = bodyStart; i < limit; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    const isFenced = closeOf[i - bodyStart] !== -1
    if (!isFenced) {
      // Stop extending a provisional close across an explicit `model` turn boundary.
      if (firstClose !== null && MODEL_ROLE_LINE.test(line)) {
        return { close: makeClose(firstClose), sawCommandOutput, closeOf }
      }
      const trailing = closeLineTrailing(line)
      if (trailing !== null) {
        const endedWithModel = trailing === 'model'
        if (
          LOG_LINE.test(lastNonBlankText) ||
          endedWithModel ||
          (!sawCommandOutput && firstClose === null)
        ) {
          return { close: makeClose(i, endedWithModel), sawCommandOutput, closeOf }
        }
        firstClose ??= i
      }
    }
    if (trimmed) {
      sawCommandOutput ||=
        !isFenced &&
        firstClose === null &&
        (COMMAND_OUTPUT_LINE.test(trimmed) || trimmed.startsWith(OUTPUT_PREVIEW_PREFIX))
      lastNonBlankText = trimmed
    }
  }
  return { close: firstClose !== null ? makeClose(firstClose) : null, sawCommandOutput, closeOf }
}

function hasBalancedTrailingReplyFence(lines: string[], closeLine: number, limit: number): boolean {
  const firstAfter = findNonBlank(lines, closeLine + 1, limit, 1)
  const firstMatch = firstAfter === -1 ? null : FENCE_MARKER.exec(lines[firstAfter]!)
  if (
    firstAfter === -1 ||
    (firstMatch && /^[ \t]*$/.test(lines[firstAfter]!.slice(firstMatch[0].length)))
  ) {
    return false
  }
  let closed = false
  let fence: string | undefined
  for (let i = firstAfter; i < limit; i++) {
    const next = nextFenceState(fence, lines[i]!)
    fence = next.opener
    closed ||= next.closed
  }
  return closed && fence === undefined
}
export function scanTaskNoticeClose(lines: string[], bodyStart: number, limit: number) {
  const direct = findUnfencedClose(lines, bodyStart, limit)
  if (direct.close) {
    return direct.close
  }
  // Retry once at the last `Log:`-preceded close when an unclosed Command output fence paired with a balanced trailing reply fence.
  if (direct.sawCommandOutput) {
    for (let i = limit - 1; i >= bodyStart; i--) {
      const prev =
        closeLineTrailing(lines[i]!) !== null ? findNonBlank(lines, i - 1, bodyStart, -1) : -1
      if (prev === -1 || !LOG_LINE.test(lines[prev]!.trim())) {
        continue
      }
      if (direct.closeOf[i - bodyStart]! > i && hasBalancedTrailingReplyFence(lines, i, limit)) {
        return findUnfencedClose(lines, bodyStart, i + 1).close
      }
      break
    }
  }
  const last = limit === lines.length ? findNonBlank(lines, lines.length - 1, bodyStart, -1) : -1
  return last !== -1 && TRUNCATION_LINE.test(lines[last]!.trim())
    ? makeClose(lines.length - 1, false, true, last)
    : null
}
export function summarizeTaskNotice(
  header: TaskNoticeHeader,
  lines: string[],
  bodyStart: number,
  bodyEnd: number
): string {
  if (header.kind === 'subagent-callback') {
    return ''
  }
  if (header.kind !== 'task-result') {
    return header.kind === 'still-running'
      ? `Background command is still running after ${header.after}.`
      : 'All background tasks were stopped.'
  }
  let duration: string | undefined
  let exitCode: string | undefined
  let timedOut = TIMED_OUT_LINE.test(header.inlineDetail)
  let canceled = CANCELED_LINE.test(header.inlineDetail)
  for (let i = bodyStart, inspected = 0; i < bodyEnd && inspected < 10; i++) {
    const t = lines[i]!.trim()
    if (!t || t.startsWith(OUTPUT_PREVIEW_PREFIX) || t === OUTPUT_PREVIEW_HEADER) {
      continue
    }
    if (COMMAND_OUTPUT_LINE.test(t) || LOG_LINE.test(t)) {
      break
    }
    inspected++
    duration ??= DURATION_LINE.exec(t)?.[1]
    exitCode ??= EXIT_CODE_LINE.exec(t)?.[1]
    timedOut ||= TIMED_OUT_LINE.test(t)
    canceled ||= CANCELED_LINE.test(t)
  }
  const status =
    header.verb === 'canceled' || canceled
      ? 'Background task was canceled'
      : header.verb === 'timed-out' || timedOut
        ? 'Background task timed out'
        : header.verb === 'failed'
          ? 'Background task failed'
          : 'Background task finished'
  const details = [duration, exitCode !== undefined ? `exit code ${exitCode}` : ''].filter(Boolean)
  return details.length > 0 ? `${status} (${details.join(', ')}).` : `${status}.`
}

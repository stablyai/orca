// Pure linear-time unwrapper for echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices.
// Kept free of journal/view imports so hook listeners and scanners can reuse it without pulling view code.

import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import {
  findNonBlank,
  matchesMarkerLine,
  nextFenceState,
  parseTaskNoticeHeader,
  scanTaskNoticeClose,
  summarizeTaskNotice,
  SYSTEM_MESSAGE_OPEN,
  SYSTEM_MESSAGE_PREAMBLE,
  type TaskNoticeHeader
} from './antigravity-task-notice-parser'

const USER_ROLE_LINE = /^ {0,3}user[ \t]*$/
const MODEL_ROLE_LINE = /^ {0,3}model[ \t]*$/

type NoticeSpan = { start: number; end: number; summary: string }

function trimBlankLines(lines: string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  return lines.slice(start, end).join('\n')
}

function isQuietRange(lines: string[], start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const trimmed = lines[i]!.trim()
    if (trimmed && !isQuietBotResult(trimmed)) {
      return false
    }
  }
  return true
}

function pushProseChunk(lines: string[], start: number, end: number, out: string[]): boolean {
  if (start >= end || isQuietRange(lines, start, end)) {
    return false
  }
  const chunk = trimBlankLines(stripQuietBotMarker(trimBlankLines(lines, start, end)).split('\n'))
  if (chunk) {
    out.push(chunk)
  }
  return true
}

/** Unwraps echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices in raw assistant text. */
export function unwrapAntigravityTaskNoticeEcho(text: string): string | null | undefined {
  if (
    !text.includes(SYSTEM_MESSAGE_OPEN) ||
    !text.includes('[Message] ') ||
    !text.includes('sender=') ||
    !text.includes('content=')
  ) {
    return undefined
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const openers: { openLine: number; headerLine: number; header: TaskNoticeHeader }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!matchesMarkerLine(lines[i]!, SYSTEM_MESSAGE_OPEN, true)) {
      continue
    }
    const headerLine = findNonBlank(lines, i + 1, lines.length, 1)
    const header = headerLine === -1 ? null : parseTaskNoticeHeader(lines[headerLine]!)
    if (header) {
      openers.push({ openLine: i, headerLine, header })
    }
  }
  if (openers.length === 0) {
    return undefined
  }

  const spans: NoticeSpan[] = []
  let outerFence: string | undefined
  let prevSpanEnd = 0
  let cursor = 0
  let hasPriorProse = false
  // Monotonic scan over [prevSpanEnd, ...) so rejected candidates never rescan earlier quiet lines.
  let quietScanPos = 0
  let firstNonQuietLine = -1
  const isQuietBefore = (target: number): boolean => {
    if (hasPriorProse) {
      return false
    }
    while (firstNonQuietLine === -1 && quietScanPos < target) {
      const trimmed = lines[quietScanPos]!.trim()
      if (trimmed && !isQuietBotResult(trimmed)) {
        firstNonQuietLine = quietScanPos
        break
      }
      quietScanPos++
    }
    return firstNonQuietLine === -1 || firstNonQuietLine >= target
  }

  for (let i = 0; i < lines.length; i++) {
    while (cursor < openers.length && openers[cursor]!.openLine < i) {
      cursor++
    }
    const line = lines[i]!
    const prevFence = outerFence
    outerFence = nextFenceState(outerFence, line).opener
    if (prevFence !== undefined || outerFence !== undefined) {
      continue
    }
    const candidate = openers[cursor]
    if (candidate?.openLine !== i) {
      continue
    }

    let spanStart = i
    let hasEchoWrapper = false
    const prev = findNonBlank(lines, i - 1, prevSpanEnd, -1)
    const quietBeforePrev = prev === -1 ? isQuietBefore(i) : isQuietBefore(prev)
    if (prev !== -1 && matchesMarkerLine(lines[prev]!, SYSTEM_MESSAGE_PREAMBLE, quietBeforePrev)) {
      spanStart = prev
      hasEchoWrapper = true
      const before = findNonBlank(lines, prev - 1, prevSpanEnd, -1)
      if (before !== -1 && USER_ROLE_LINE.test(lines[before]!)) {
        spanStart = before
      }
    } else if (prev !== -1 && USER_ROLE_LINE.test(lines[prev]!)) {
      spanStart = prev
      hasEchoWrapper = true
    }

    const quietBeforeSpan = isQuietBefore(spanStart)
    // After real prose, require an echo wrapper (`user` label or preamble) so unfenced quoted notices stay verbatim.
    if (!quietBeforeSpan && !hasEchoWrapper) {
      continue
    }
    if (!matchesMarkerLine(line, SYSTEM_MESSAGE_OPEN, quietBeforeSpan)) {
      continue
    }
    const searchLimit = openers[cursor + 1]?.openLine ?? lines.length
    const close = scanTaskNoticeClose(lines, candidate.headerLine + 1, searchLimit)
    if (!close) {
      continue
    }

    let spanEnd = close.line
    if (!close.truncated) {
      const after = findNonBlank(lines, close.line + 1, searchLimit, 1)
      if (after !== -1 && MODEL_ROLE_LINE.test(lines[after]!)) {
        spanEnd = after
      }
    }
    if (!quietBeforeSpan) {
      hasPriorProse = true
    }
    spans.push({
      start: spanStart,
      end: spanEnd,
      summary: summarizeTaskNotice(candidate.header, lines, candidate.headerLine + 1, close.bodyEnd)
    })
    prevSpanEnd = spanEnd + 1
    quietScanPos = prevSpanEnd
    firstNonQuietLine = -1
    i = spanEnd
  }
  if (spans.length === 0) {
    return undefined
  }

  const kept: string[] = []
  let hasRealProse = false
  let pos = 0
  for (const span of spans) {
    if (pushProseChunk(lines, pos, span.start, kept)) {
      hasRealProse = true
    }
    pos = span.end + 1
  }
  if (pushProseChunk(lines, pos, lines.length, kept)) {
    hasRealProse = true
  }
  return hasRealProse ? kept.join('\n\n') : spans.map((s) => s.summary).join('\n') || null
}

// Pure linear-time unwrapper for echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices.

import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import { createParagraphInlineCodeChecker } from './antigravity-task-notice-inline-code'
import * as P from './antigravity-task-notice-parser'

const USER_ROLE_LINE = /^ {0,3}user[ \t]*$/
const FENCE_CLOSE_LINE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function buildMaxClosingFence(lines: string[]) {
  const max = { '`': new Int32Array(lines.length), '~': new Int32Array(lines.length) }
  for (let i = lines.length - 1, maxB = 0, maxT = 0; i >= 0; i--) {
    const m = FENCE_CLOSE_LINE.exec(lines[i]!)?.[1]
    if (m?.[0] === '~') {
      maxT = Math.max(maxT, m.length)
    } else if (m) {
      maxB = Math.max(maxB, m.length)
    }
    max['`'][i] = maxB
    max['~'][i] = maxT
  }
  return max
}

function trimBlankLines(lines: string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  return lines.slice(start, end).join('\n')
}

function pushProseChunk(lines: string[], start: number, end: number, out: string[]): boolean {
  let hasProse = false
  for (let i = start; i < end && !hasProse; i++) {
    const trimmed = lines[i]!.trim()
    hasProse = Boolean(trimmed && !isQuietBotResult(trimmed))
  }
  if (!hasProse) {
    return false
  }
  const chunk = trimBlankLines(stripQuietBotMarker(trimBlankLines(lines, start, end)).split('\n'))
  if (chunk) {
    out.push(chunk)
  }
  return true
}

/** Advance past inner openers enclosed in balanced fences before calling `scanTaskNoticeClose` once. */
function computeSearchLimitSkippingFencedOpeners(
  lines: string[],
  bodyStart: number,
  openers: readonly { openLine: number }[],
  cursor: number,
  getMaxClosingFence: () => ReturnType<typeof buildMaxClosingFence>
): number {
  let limitIdx = cursor + 1
  let scanPos = bodyStart
  let fence: string | undefined
  let lastNonBlankText = ''
  let sawStrongCloseInFence = false
  let sawAnyCloseInFence = false
  while (limitIdx < openers.length) {
    const targetOpen = openers[limitIdx]!.openLine
    while (scanPos < targetOpen) {
      const line = lines[scanPos]!
      const trimmed = line.trim()
      if (fence !== undefined) {
        const trailing = P.closeLineTrailing(line)
        if (trailing !== null) {
          sawAnyCloseInFence = true
          const nextLine = P.findNonBlank(lines, scanPos + 1, targetOpen, 1)
          const nextIsModel =
            trailing === 'model' || (nextLine !== -1 && P.MODEL_ROLE_LINE.test(lines[nextLine]!))
          if (P.LOG_LINE.test(lastNonBlankText) || nextIsModel) {
            sawStrongCloseInFence = true
          }
        }
      }
      const next = P.nextFenceState(fence, line)
      fence = next.opener
      if (next.closed) {
        sawStrongCloseInFence = false
        sawAnyCloseInFence = false
      }
      lastNonBlankText = trimmed || lastNonBlankText
      scanPos++
    }
    if (fence === undefined || sawStrongCloseInFence) {
      break
    }
    if (sawAnyCloseInFence) {
      const prevLine = P.findNonBlank(lines, targetOpen - 1, bodyStart, -1)
      if (
        prevLine !== -1 &&
        (USER_ROLE_LINE.test(lines[prevLine]!) ||
          P.matchesMarkerLine(lines[prevLine]!, P.SYSTEM_MESSAGE_PREAMBLE, false))
      ) {
        break
      }
    }
    const char = fence[0] === '~' ? '~' : '`'
    if (scanPos >= lines.length || fence.length > getMaxClosingFence()[char][scanPos]!) {
      break
    }
    let closePos = scanPos
    let state: string | undefined = fence
    while (closePos < lines.length && state !== undefined) {
      state = P.nextFenceState(state, lines[closePos]!).opener
      closePos++
    }
    if (state !== undefined) {
      break
    }
    fence = undefined
    sawStrongCloseInFence = false
    sawAnyCloseInFence = false
    scanPos = closePos
    while (limitIdx < openers.length && openers[limitIdx]!.openLine < closePos) {
      limitIdx++
    }
  }
  return openers[limitIdx]?.openLine ?? lines.length
}

/** Unwraps echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices in raw assistant text. */
export function unwrapAntigravityTaskNoticeEcho(text: string): string | null | undefined {
  if (
    !text.includes(P.SYSTEM_MESSAGE_OPEN) ||
    !text.includes('[Message] ') ||
    !text.includes('sender=') ||
    !text.includes('content=')
  ) {
    return undefined
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const openers: { openLine: number; headerLine: number; header: P.TaskNoticeHeader }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!P.matchesMarkerLine(lines[i]!, P.SYSTEM_MESSAGE_OPEN, true)) {
      continue
    }
    const headerLine = P.findNonBlank(lines, i + 1, lines.length, 1)
    const header = headerLine === -1 ? null : P.parseTaskNoticeHeader(lines[headerLine]!)
    if (header) {
      openers.push({ openLine: i, headerLine, header })
    }
  }
  if (openers.length === 0) {
    return undefined
  }

  const inInlineCode = createParagraphInlineCodeChecker(lines)
  let maxClosingFence: ReturnType<typeof buildMaxClosingFence> | null = null
  const getMaxClosingFence = () => (maxClosingFence ??= buildMaxClosingFence(lines))
  const spans: { start: number; end: number; summary: string }[] = []
  let outerFence: string | undefined
  let fenceFloor = 0
  let prevSpanEnd = 0
  let cursor = 0
  let hasPriorProse = false
  let afterModelTurn = false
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
    outerFence = P.nextFenceState(outerFence, line).opener
    if (prevFence !== undefined || outerFence !== undefined) {
      if (prevFence !== undefined && outerFence === undefined) {
        fenceFloor = i + 1
      }
      continue
    }
    const inlineFloor = Math.max(prevSpanEnd, fenceFloor)
    const candidate = openers[cursor]
    if (candidate?.openLine !== i || inInlineCode(i, inlineFloor)) {
      continue
    }

    let spanStart = i
    let hasEchoWrapper = false
    const prev = P.findNonBlank(lines, i - 1, prevSpanEnd, -1)
    const isUserAt = (idx: number) =>
      idx !== -1 && USER_ROLE_LINE.test(lines[idx]!) && !inInlineCode(idx, inlineFloor)
    const quietBeforePrev =
      !afterModelTurn && (prev === -1 ? isQuietBefore(i) : isQuietBefore(prev))
    if (
      prev !== -1 &&
      P.matchesMarkerLine(lines[prev]!, P.SYSTEM_MESSAGE_PREAMBLE, quietBeforePrev) &&
      !inInlineCode(prev, inlineFloor)
    ) {
      const before = P.findNonBlank(lines, prev - 1, prevSpanEnd, -1)
      spanStart = isUserAt(before) ? before : prev
      hasEchoWrapper = true
    } else if (isUserAt(prev)) {
      spanStart = prev
      hasEchoWrapper = true
    } else if (spans.length > 0 && prev === -1 && !afterModelTurn) {
      hasEchoWrapper = true
    }

    const quietBeforeSpan = isQuietBefore(spanStart)
    // Require `user`/preamble after real prose or a consumed `model` turn boundary.
    if (
      ((afterModelTurn || !quietBeforeSpan) && !hasEchoWrapper) ||
      !P.matchesMarkerLine(line, P.SYSTEM_MESSAGE_OPEN, !afterModelTurn && quietBeforeSpan)
    ) {
      continue
    }
    const bodyStart = candidate.headerLine + 1
    const searchLimit = computeSearchLimitSkippingFencedOpeners(
      lines,
      bodyStart,
      openers,
      cursor,
      getMaxClosingFence
    )
    const close = P.scanTaskNoticeClose(lines, bodyStart, searchLimit)
    if (!close) {
      continue
    }

    let spanEnd = close.line
    let consumedModel = close.endedWithModel
    if (!close.truncated && !consumedModel) {
      const after = P.findNonBlank(lines, close.line + 1, searchLimit, 1)
      if (after !== -1 && P.MODEL_ROLE_LINE.test(lines[after]!)) {
        spanEnd = after
        consumedModel = true
      }
    }
    hasPriorProse ||= !quietBeforeSpan
    afterModelTurn = consumedModel
    const summary = P.summarizeTaskNotice(candidate.header, lines, bodyStart, close.bodyEnd)
    spans.push({ start: spanStart, end: spanEnd, summary })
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
    hasRealProse = pushProseChunk(lines, pos, span.start, kept) || hasRealProse
    pos = span.end + 1
  }
  return pushProseChunk(lines, pos, lines.length, kept) || hasRealProse
    ? kept.join('\n\n')
    : spans.map((s) => s.summary).join('\n') || null
}

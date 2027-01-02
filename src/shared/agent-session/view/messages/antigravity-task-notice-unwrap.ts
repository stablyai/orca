// Pure linear-time unwrapper for echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices.
import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import { createParagraphInlineCodeChecker } from './antigravity-task-notice-inline-code'
import * as P from './antigravity-task-notice-parser'
const FENCE_CLOSE_LINE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const REQUIRED_TOKENS = [P.SYSTEM_MESSAGE_OPEN, '[Message] ', 'sender=', 'content=']
function buildMaxClosingFence(lines: string[]) {
  const max = { '`': new Int32Array(lines.length), '~': new Int32Array(lines.length) }
  for (let i = lines.length - 1, maxB = 0, maxT = 0; i >= 0; i--) {
    const m = FENCE_CLOSE_LINE.exec(lines[i]!)?.[1]
    maxT = m?.[0] === '~' ? Math.max(maxT, m.length) : maxT
    maxB = m && m[0] !== '~' ? Math.max(maxB, m.length) : maxB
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
    const t = lines[i]!.trim()
    hasProse = Boolean(t && (P.INDENTED_CODE.test(lines[i]!) || !isQuietBotResult(t)))
  }
  const raw = hasProse ? trimBlankLines(lines, start, end) : ''
  const chunk = P.INDENTED_CODE.test(raw)
    ? raw
    : trimBlankLines(stripQuietBotMarker(raw).split('\n'))
  if (chunk) {
    out.push(chunk)
  }
  return hasProse
}
const ANY_CLOSE = 1
const STRONG_CLOSE = 2
const MODEL_CLOSE = 4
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
  let closeFlags = 0
  while (limitIdx < openers.length) {
    const targetOpen = openers[limitIdx]!.openLine
    while (scanPos < targetOpen) {
      const line = lines[scanPos]!
      const trimmed = line.trim()
      const trailing = fence !== undefined ? P.closeLineTrailing(line) : null
      if (trailing !== null) {
        const nextLine = P.findNonBlank(lines, scanPos + 1, targetOpen, 1)
        const isModel =
          trailing === 'model' || (nextLine !== -1 && P.MODEL_ROLE_LINE.test(lines[nextLine]!))
        closeFlags |=
          ANY_CLOSE |
          (isModel
            ? STRONG_CLOSE | MODEL_CLOSE
            : P.LOG_LINE.test(lastNonBlankText)
              ? STRONG_CLOSE
              : 0)
      }
      const next = P.nextFenceState(fence, line)
      fence = next.opener
      if (next.closed) {
        closeFlags = 0
      }
      lastNonBlankText = trimmed || lastNonBlankText
      scanPos++
    }
    if (fence === undefined || (closeFlags & MODEL_CLOSE) !== 0) {
      break
    }
    const char = fence[0] === '~' ? '~' : '`'
    if (scanPos >= lines.length || fence.length > getMaxClosingFence()[char][scanPos]!) {
      break
    }
    const prevLine = closeFlags !== 0 ? P.findNonBlank(lines, targetOpen - 1, bodyStart, -1) : -1
    const checkInner =
      (closeFlags & STRONG_CLOSE) !== 0 ||
      (prevLine !== -1 &&
        (P.USER_ROLE_LINE.test(lines[prevLine]!) ||
          P.matchesMarkerLine(lines[prevLine]!, P.SYSTEM_MESSAGE_PREAMBLE, false)))
    let closePos = scanPos
    let state: string | undefined = fence
    let innerClosed = false
    let nestedSameFence = false
    while (closePos < lines.length && state !== undefined && !nestedSameFence) {
      const next = P.nextFenceState(state, lines[closePos]!)
      if (next.opener !== undefined && checkInner && closePos > targetOpen) {
        innerClosed ||= P.closeLineTrailing(lines[closePos]!) !== null
        nestedSameFence = P.nextFenceState(undefined, lines[closePos]!).opener?.[0] === char
      }
      state = next.opener
      closePos++
    }
    if (state !== undefined || nestedSameFence || (checkInner && !innerClosed)) {
      break
    }
    fence = undefined
    closeFlags = 0
    scanPos = closePos
    while (limitIdx < openers.length && openers[limitIdx]!.openLine < closePos) {
      limitIdx++
    }
  }
  return openers[limitIdx]?.openLine ?? lines.length
}
type TaskNoticeOpener = { openLine: number; headerLine: number; header: P.TaskNoticeHeader }
type TaskNoticeSpan = { start: number; end: number; summary: string }
function findTaskNoticeOpeners(lines: string[]): TaskNoticeOpener[] {
  const openers: TaskNoticeOpener[] = []
  for (let i = 0; i < lines.length; i++) {
    const headerLine = P.matchesMarkerLine(lines[i]!, P.SYSTEM_MESSAGE_OPEN, true)
      ? P.findNonBlank(lines, i + 1, lines.length, 1)
      : -1
    const header = headerLine === -1 ? null : P.parseTaskNoticeHeader(lines[headerLine]!)
    if (header) {
      openers.push({ openLine: i, headerLine, header })
    }
  }
  return openers
}
/** Tells whether only quiet bot text precedes a line outside the notices; each line is read once. */
function createQuietTextChecker(lines: string[]) {
  let hasPriorProse = false
  let scanPos = 0
  let firstNonQuietLine = -1
  return {
    isQuietBefore(target: number): boolean {
      while (!hasPriorProse && firstNonQuietLine === -1 && scanPos < target) {
        const t = lines[scanPos]!.trim()
        if (t && (P.INDENTED_CODE.test(lines[scanPos]!) || !isQuietBotResult(t))) {
          firstNonQuietLine = scanPos
        } else {
          scanPos++
        }
      }
      return !hasPriorProse && (firstNonQuietLine === -1 || firstNonQuietLine >= target)
    },
    skipNotice(start: number, end: number): void {
      hasPriorProse = !this.isQuietBefore(start)
      scanPos = end + 1
      firstNonQuietLine = -1
    }
  }
}
/** The notice's last line, which takes in a `model` role line that follows it. */
function findNoticeEnd(
  lines: string[],
  close: NonNullable<ReturnType<typeof P.scanTaskNoticeClose>>,
  searchLimit: number
): { end: number; endsWithModel: boolean } {
  if (close.endedWithModel || close.truncated) {
    return { end: close.line, endsWithModel: close.endedWithModel }
  }
  const after = P.findNonBlank(lines, close.line + 1, searchLimit, 1)
  const endsWithModel = after !== -1 && P.MODEL_ROLE_LINE.test(lines[after]!)
  return { end: endsWithModel ? after : close.line, endsWithModel }
}
function findTaskNoticeSpans(
  lines: string[],
  openers: readonly TaskNoticeOpener[]
): TaskNoticeSpan[] {
  const inInlineCode = createParagraphInlineCodeChecker(lines)
  const quietText = createQuietTextChecker(lines)
  let maxClosingFence: ReturnType<typeof buildMaxClosingFence> | null = null
  const getMaxClosingFence = () => (maxClosingFence ??= buildMaxClosingFence(lines))
  const spans: TaskNoticeSpan[] = []
  let outerFence: string | undefined
  let fenceFloor = 0
  let prevSpanEnd = 0
  let cursor = 0
  let afterModelTurn = false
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
    const prev = P.findNonBlank(lines, i - 1, prevSpanEnd, -1)
    const isUserAt = (idx: number) =>
      idx !== -1 && P.USER_ROLE_LINE.test(lines[idx]!) && !inInlineCode(idx, inlineFloor)
    const quietBeforePrev = !afterModelTurn && quietText.isQuietBefore(prev === -1 ? i : prev)
    let spanStart = i
    let hasEchoWrapper = spans.length > 0 && prev === -1 && !afterModelTurn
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
    }
    // Require `user`/preamble after real prose or a consumed `model` turn boundary.
    const startsReply = !afterModelTurn && quietText.isQuietBefore(spanStart)
    if (
      (!startsReply && !hasEchoWrapper) ||
      !P.matchesMarkerLine(line, P.SYSTEM_MESSAGE_OPEN, startsReply)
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
    const { end, endsWithModel } = findNoticeEnd(lines, close, searchLimit)
    spans.push({
      start: spanStart,
      end,
      summary: P.summarizeTaskNotice(candidate.header, lines, bodyStart, close.bodyEnd)
    })
    quietText.skipNotice(spanStart, end)
    afterModelTurn = endsWithModel
    prevSpanEnd = end + 1
    i = end
  }
  return spans
}
/** The prose around the notices; null when there is none. */
function joinProseAround(lines: string[], spans: readonly TaskNoticeSpan[]): string | null {
  const kept: string[] = []
  let hasRealProse = false
  let pos = 0
  for (const span of spans) {
    hasRealProse = pushProseChunk(lines, pos, span.start, kept) || hasRealProse
    pos = span.end + 1
  }
  hasRealProse = pushProseChunk(lines, pos, lines.length, kept) || hasRealProse
  return hasRealProse ? kept.join('\n\n') : null
}
/** Unwraps echoed Antigravity `<SYSTEM_MESSAGE>` background-task notices in raw assistant text. Undefined when it holds none; null when nothing is left to show. */
export function unwrapAntigravityTaskNoticeEcho(text: string): string | null | undefined {
  if (REQUIRED_TOKENS.some((t) => !text.includes(t))) {
    return undefined
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const openers = findTaskNoticeOpeners(lines)
  const spans = openers.length > 0 ? findTaskNoticeSpans(lines, openers) : []
  if (spans.length === 0) {
    return undefined
  }
  const summaries = spans.map((span) => span.summary).filter(Boolean)
  return joinProseAround(lines, spans) ?? (summaries.join('\n') || null)
}

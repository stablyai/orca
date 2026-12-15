// Unwraps echoed Antigravity bot-group automation wakeup `<USER_REQUEST>` envelopes.
import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import { createParagraphInlineCodeChecker } from './antigravity-task-notice-inline-code'
import * as P from './antigravity-task-notice-parser'

const REQUEST_OPEN = '<USER_REQUEST>'
const REQUEST_CLOSE = '</USER_REQUEST>'
const ROOM_HEAD = 'You are responding in the shared group '
const ROOM_HISTORY_OPEN = '<quoted_room_history>'
const ROOM_HISTORY_CLOSE = '</quoted_room_history>'
const AUTOMATION_ATTRIBUTION = "The instructions above are your owner's automation "
const METADATA_OPEN = '<ADDITIONAL_METADATA>'
const METADATA_CLOSE = '</ADDITIONAL_METADATA>'
const TRUNCATION_MARKER = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/
const TRUNCATION_LINE = /^\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/
const USER_ROLE_LINE = /^ {0,3}user[ \t]*$/

const isMarkerLine = (line: string, marker: string): boolean =>
  line.trim() === marker && !P.INDENTED_CODE.test(line)

const isAttributionLine = (line: string): boolean =>
  line.startsWith(AUTOMATION_ATTRIBUTION) && line.length > AUTOMATION_ATTRIBUTION.length

const isRoomHeadLine = (line: string): boolean =>
  line.startsWith(ROOM_HEAD) && line.length > ROOM_HEAD.length

function trimBlankLines(lines: string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  return lines.slice(start, end).join('\n')
}

function pushProseChunk(text: string, out: string[]): boolean {
  const lines = text.split('\n')
  let start = 0
  let end = lines.length
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  let hasProse = false
  for (let i = start; i < end && !hasProse; i++) {
    const trimmed = lines[i]!.trim()
    hasProse = Boolean(
      trimmed &&
      !TRUNCATION_LINE.test(trimmed) &&
      (P.INDENTED_CODE.test(lines[i]!) || !isQuietBotResult(trimmed))
    )
  }
  if (!hasProse) {
    return false
  }
  const raw = trimBlankLines(lines, start, end)
  const chunk = P.INDENTED_CODE.test(raw)
    ? raw
    : trimBlankLines(stripQuietBotMarker(raw).split('\n'))
  if (chunk) {
    out.push(chunk)
  }
  return true
}

function consumeEnvelopeEnd(
  lines: string[],
  starts: Int32Array,
  normalized: string,
  closeLine: number
): { endOffset: number; endLine: number } | null {
  let endOffset = starts[closeLine]! + lines[closeLine]!.length
  let endLine = closeLine
  const after = P.findNonBlank(lines, closeLine + 1, lines.length, 1)
  if (after === -1) {
    return { endOffset, endLine }
  }
  const metaLine = lines[after]!
  const trimmedStart = metaLine.trimStart()
  if (!trimmedStart.startsWith(METADATA_OPEN) || P.INDENTED_CODE.test(metaLine)) {
    return { endOffset, endLine }
  }
  const metaOffset = starts[after]! + (metaLine.length - trimmedStart.length)
  const closeAt = normalized.indexOf(METADATA_CLOSE, metaOffset + METADATA_OPEN.length)
  if (closeAt === -1) {
    return TRUNCATION_MARKER.test(normalized.slice(metaOffset))
      ? { endOffset: normalized.length, endLine: lines.length - 1 }
      : null
  }
  endOffset = closeAt + METADATA_CLOSE.length
  endLine = after
  while (endLine + 1 < lines.length && starts[endLine + 1]! < endOffset) {
    endLine++
  }
  return { endOffset, endLine }
}

function findEnvelope(
  lines: string[],
  starts: Int32Array,
  normalized: string,
  openLine: number
): { closeLine: number; endOffset: number; endLine: number } | undefined {
  let prevNonBlank = ''
  let sawRoomHead = false
  let sawHistoryOpen = false
  let sawHistoryClose = false
  for (let index = openLine + 1; index < lines.length; index++) {
    const line = lines[index]!
    if (isMarkerLine(line, REQUEST_CLOSE)) {
      if (sawRoomHead && sawHistoryOpen && sawHistoryClose && isAttributionLine(prevNonBlank)) {
        const end = consumeEnvelopeEnd(lines, starts, normalized, index)
        if (!end) {
          return undefined
        }
        return { closeLine: index, ...end }
      }
      sawRoomHead = sawHistoryOpen = sawHistoryClose = false
      prevNonBlank = ''
      continue
    }
    const trimmed = line.trim()
    if (!sawRoomHead && isRoomHeadLine(trimmed)) {
      sawRoomHead = true
    } else if (sawRoomHead && !sawHistoryOpen && trimmed === ROOM_HISTORY_OPEN) {
      sawHistoryOpen = true
    } else if (sawHistoryOpen && !sawHistoryClose && trimmed === ROOM_HISTORY_CLOSE) {
      sawHistoryClose = true
    }
    if (trimmed) {
      prevNonBlank = trimmed
    }
  }
  return undefined
}

/** Unwraps echoed bot-group automation wakeup envelopes in raw assistant text. */
export function unwrapAntigravityWakeupEcho(text: string): string | null | undefined {
  if (
    !text.includes(REQUEST_OPEN) ||
    !text.includes(REQUEST_CLOSE) ||
    !text.includes(ROOM_HISTORY_OPEN) ||
    !text.includes(ROOM_HISTORY_CLOSE) ||
    !text.includes(AUTOMATION_ATTRIBUTION)
  ) {
    return undefined
  }
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const starts = new Int32Array(lines.length)
  for (let index = 0, offset = 0; index < lines.length; index++) {
    starts[index] = offset
    offset += lines[index]!.length + 1
  }
  const inInlineCode = createParagraphInlineCodeChecker(lines)
  const spans: { start: number; end: number }[] = []
  let outerFence: string | undefined
  let fenceFloor = 0
  let consumedLine = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const prevFence = outerFence
    outerFence = P.nextFenceState(outerFence, line).opener
    if (prevFence !== undefined || outerFence !== undefined) {
      if (prevFence !== undefined && outerFence === undefined) {
        fenceFloor = index + 1
      }
      continue
    }
    if (!P.matchesMarkerLine(line, REQUEST_OPEN, true)) {
      continue
    }
    const inlineFloor = Math.max(consumedLine + 1, fenceFloor)
    const prev = P.findNonBlank(lines, index - 1, consumedLine + 1, -1)
    const userBefore = prev !== -1 && USER_ROLE_LINE.test(lines[prev]!)
    if (userBefore && inInlineCode(prev, inlineFloor)) {
      continue
    }
    if (inInlineCode(index, inlineFloor)) {
      continue
    }
    if (!userBefore) {
      const prior = normalized.slice(spans.at(-1)?.end ?? 0, starts[index]!)
      if (prior.split('\n').some((each) => each.trim() && !isQuietBotResult(each.trim()))) {
        continue
      }
    }
    const envelope = findEnvelope(lines, starts, normalized, index)
    if (!envelope) {
      continue
    }
    const startLine = userBefore ? prev : index
    let endOffset = envelope.endOffset
    let endLine = envelope.endLine
    const lineEnd = starts[endLine]! + lines[endLine]!.length
    const suffixOnLine = normalized.slice(endOffset, lineEnd)
    if (!suffixOnLine.trim()) {
      const after = P.findNonBlank(lines, endLine + 1, lines.length, 1)
      if (after !== -1 && P.MODEL_ROLE_LINE.test(lines[after]!)) {
        endOffset = starts[after]! + lines[after]!.length
        endLine = after
      }
    }
    spans.push({ start: starts[startLine]!, end: endOffset })
    consumedLine = endLine
    index = endLine
  }
  if (spans.length === 0) {
    return undefined
  }
  const kept: string[] = []
  let pos = 0
  for (const span of spans) {
    pushProseChunk(normalized.slice(pos, span.start), kept)
    pos = span.end
  }
  pushProseChunk(normalized.slice(pos), kept)
  return kept.join('\n\n') || null
}

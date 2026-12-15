// Display projection for imported Antigravity assistant steps that echoed an incoming
// `<USER_REQUEST>` orchestration mail envelope (e.g. `NO_REPLYCP<USER_REQUEST>...worker_done...`).

import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  antigravityAssistantMessageText,
  stripAntigravityOrcaContextPrefix
} from './antigravity-orca-context-prefix'

const REQUEST_OPEN = '<USER_REQUEST>'
const REQUEST_CLOSE = '</USER_REQUEST>'
const METADATA_OPEN = '<ADDITIONAL_METADATA>'
const METADATA_CLOSE = '</ADDITIONAL_METADATA>'
const BANNER_HEADER =
  /^\u2500{4} From: .+ \((?:status|dispatch|worker_done|merge_ready|escalation|handoff|decision_gate|question|heartbeat)\) \u2500{4}$/
const SUBJECT_PREFIX = 'Subject: '
const BANNER_SEPARATOR = '\u2500'.repeat(60)
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,}|<{3,}|>{3,})/
const LEGACY_GUIDANCE = [
  '[Inspection only: reply and acknowledgment are unavailable.]',
  '[Use only the supported legacy action shown below.]',
  '[This bounded recovery replay may already have been seen. Use only the action shown below.]'
]
const FOLLOW_UP =
  /^\[(?:Reply: |To give this worker more work: |Its follow-up .+ is running; to message it: |To start more work on .+: |To start a new worker: |To answer its sender: )/
const ITEM_HINT = '[This worker was started for item '
const PAYLOAD_PREFIX = '[Payload: '
const TRUNCATION_MARKER = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/

function trimBlankLines(lines: string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  return lines.slice(start, end).join('\n')
}

const isNote = (line: string, prefix: string): boolean =>
  line.startsWith(prefix) && line.endsWith(']')

const isMailPadding = (line: string): boolean =>
  !line.trim() || isNote(line, '[Agent mail. ') || isNote(line, '[Orca: ')

const isMailBannerAt = (lines: string[], index: number): boolean =>
  Boolean(lines[index + 1]?.startsWith(SUBJECT_PREFIX)) && BANNER_HEADER.test(lines[index]!)

function mailBodyEnd(lines: string[], start: number, end: number, fenced: Uint8Array): number {
  if (end > start && !fenced[end - 1] && isNote(lines[end - 1]!, ITEM_HINT)) {
    end--
  }
  const action = lines[end - 1]
  if (
    end > start &&
    !fenced[end - 1] &&
    action?.endsWith(']') &&
    (FOLLOW_UP.test(action) || action === '[For your information: there is nothing to answer]')
  ) {
    end--
  }
  if (end > start && !fenced[end - 1] && lines[end - 1]!.endsWith(']')) {
    for (let index = end - 1; index >= start; index--) {
      if (fenced[index]) {
        continue
      }
      const line = lines[index]!
      if (line.startsWith(PAYLOAD_PREFIX)) {
        // A complete single-line field cannot open a multiline payload.
        return index === end - 1 || !line.endsWith(']') ? index : end
      }
    }
  }
  return end
}

function isEnvelopeTailStart(lines: string[], line: number, col: number, truncated: boolean) {
  let first = lines[line]!.slice(col + REQUEST_CLOSE.length).trimStart()
  let firstLine = line
  for (let index = line + 1; (!first || isQuietBotResult(first)) && index < lines.length; index++) {
    first = lines[index]!.trimStart()
    firstLine = index
  }
  return (
    !first ||
    isQuietBotResult(first) ||
    first.startsWith(METADATA_OPEN) ||
    (truncated &&
      (firstLine === lines.length - 1 ||
        (firstLine === lines.length - 2 && METADATA_OPEN.startsWith(first.trimEnd()))))
  )
}

/** Scans forward for `</USER_REQUEST>` preceded by `BANNER_SEPARATOR` (+ optional mail padding).
 *  Without `fenced`, prefers the last close followed by `<ADDITIONAL_METADATA>`, EOF, or legacy
 *  truncation so trailing-reply fences stay outside the scan; with `fenced`, returns the first unfenced close. */
function scanMailRequestClose(
  lines: string[],
  start: number,
  limit: number,
  fenced?: Uint8Array
): { line: number; column: number; end: number } | undefined {
  let prevLine = -1
  let prevText = ''
  let match: { line: number; column: number; end: number } | undefined
  let tailMatch: { line: number; column: number; end: number } | undefined
  const hasTruncationTail = !fenced && TRUNCATION_MARKER.test(`\n${lines.at(-1)!}`)
  for (let index = start; index < limit; index++) {
    const line = lines[index]!
    const isFenced = fenced !== undefined && fenced[index] !== 0
    const column = isFenced ? -1 : line.indexOf(REQUEST_CLOSE)
    if (column !== -1) {
      const before = line.slice(0, column).trimEnd()
      const inline = Boolean(before && !isMailPadding(before))
      const sepText = inline ? before : prevText
      const sepLine = inline ? index : prevLine
      if (sepText === BANNER_SEPARATOR && (!fenced || !fenced[sepLine])) {
        match = { line: index, column, end: sepLine }
        if (fenced) {
          return match
        }
        if (isEnvelopeTailStart(lines, index, column, hasTruncationTail)) {
          tailMatch = match
        }
      }
      prevText = ''
      prevLine = -1
      continue
    }
    if (!isMailPadding(line)) {
      prevText = line.trimEnd()
      prevLine = index
    }
  }
  return tailMatch ?? match
}

function isBannerBoundaryAt(lines: string[], index: number, limit: number): boolean {
  if (lines[index] !== BANNER_SEPARATOR) {
    return false
  }
  let next = index + 1
  while (next < limit && isMailPadding(lines[next]!)) {
    next++
  }
  return next < limit && isMailBannerAt(lines, next)
}

function closedFenceLines(
  lines: string[],
  start: number,
  limit: number,
  resetAtBanner: boolean
): Uint8Array {
  const fenced = new Uint8Array(lines.length)
  let opener: string | undefined
  let fenceStart = start
  for (let index = start; index < limit; index++) {
    const line = lines[index]!
    if (resetAtBanner && opener !== undefined && isBannerBoundaryAt(lines, index, limit)) {
      opener = undefined
      continue
    }
    const match = FENCE_MARKER.exec(line)
    if (!match) {
      continue
    }
    const marker = match[1]!
    const suffix = line.slice(match[0].length)
    const bare = /^[ \t]*$/.test(suffix)
    if (opener !== undefined) {
      const closes =
        opener[0] === '<'
          ? marker[0] === '>' && marker.length === opener.length
          : marker[0] === opener[0] && marker.length >= opener.length
      if (bare && closes) {
        // An unmatched opener must leave the outer mail boundary visible.
        fenced.fill(1, fenceStart, index + 1)
        opener = undefined
      }
    } else if (
      marker[0] === '~' ||
      (marker[0] === '`' && !suffix.includes('`')) ||
      (marker[0] === '<' && bare)
    ) {
      opener = marker
      fenceStart = index
    }
  }
  return fenced
}

function summarizeMailRequest(
  lines: string[],
  index: number,
  end: number,
  fenced: Uint8Array
): string {
  const banners: string[] = []
  while (index < end) {
    const subject = collapseRepeatedReplyPrefixes(
      lines[index + 1]!.slice(SUBJECT_PREFIX.length)
    ).trim()
    index += 2
    while (
      index < end &&
      (LEGACY_GUIDANCE.includes(lines[index]!) || isNote(lines[index]!, '[Supported action: '))
    ) {
      index++
    }
    const bodyStart = index
    let nextBanner = end
    while (index < end) {
      if (lines[index] !== BANNER_SEPARATOR || fenced[index]) {
        index++
        continue
      }
      let next = index + 1
      while (next < end && isMailPadding(lines[next]!)) {
        next++
      }
      if (next < end && isMailBannerAt(lines, next)) {
        nextBanner = next
        break
      }
      index = next
    }
    const body = trimBlankLines(lines, bodyStart, mailBodyEnd(lines, bodyStart, index, fenced))
    const entry = [subject, body].filter(Boolean).join('\n\n')
    if (entry) {
      banners.push(entry)
    }
    index = nextBanner
  }
  return banners.join('\n\n---\n\n')
}

export function antigravityMailEchoDisplayText(
  item: AgentJournalRenderItem,
  cleanTail?: (tail: string) => string | null | undefined
): string | null | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const text = antigravityAssistantMessageText(item)
  if (
    text === null ||
    !text.includes(REQUEST_OPEN) ||
    !text.includes('Subject:') ||
    !text.includes('\u2500\u2500\u2500\u2500 From:')
  ) {
    return undefined
  }

  const normalized = text.replace(/\r\n?/g, '\n')
  const openIndex = normalized.indexOf(REQUEST_OPEN)
  const prefix = normalized.slice(0, openIndex)
  if (
    prefix
      .split('\n')
      .some((line) => /^(?:\t| {4})/.test(line) || (line.trim() && !isQuietBotResult(line)))
  ) {
    return undefined
  }
  const afterOpen = normalized.slice(openIndex + REQUEST_OPEN.length).replace(/^(?:[ \t]*\n)+/, '')
  const unwrapped = stripAntigravityOrcaContextPrefix(afterOpen)
  const lines = unwrapped.split('\n')
  if (!isMailBannerAt(lines, 0)) {
    return undefined
  }
  const lastClose = scanMailRequestClose(lines, 2, lines.length)
  if (!lastClose) {
    return undefined
  }
  const scanLimit = lastClose.line + 1
  const envFenced = closedFenceLines(lines, 0, scanLimit, false)
  const close = scanMailRequestClose(lines, 2, scanLimit, envFenced)
  if (!close) {
    return undefined
  }
  const summary = summarizeMailRequest(
    lines,
    0,
    close.end,
    closedFenceLines(lines, 0, close.end, true)
  )
  let tailStart = close.column + REQUEST_CLOSE.length
  for (let index = 0; index < close.line; index++) {
    tailStart += lines[index]!.length + 1
  }

  let afterMetadata = unwrapped.slice(tailStart)
  const tail = afterMetadata.trimStart()
  let sawClosedMetadata = false
  if (tail.startsWith(METADATA_OPEN)) {
    const metadataEnd = tail.indexOf(METADATA_CLOSE, METADATA_OPEN.length)
    if (metadataEnd === -1) {
      return TRUNCATION_MARKER.test(tail) ? summary || null : undefined
    }
    afterMetadata = tail.slice(metadataEnd + METADATA_CLOSE.length)
    sawClosedMetadata = true
  }
  if (TRUNCATION_MARKER.test(afterMetadata)) {
    const beforeMarker = afterMetadata.replace(TRUNCATION_MARKER, '').trim()
    if (
      !beforeMarker ||
      (!sawClosedMetadata && METADATA_OPEN.startsWith(beforeMarker)) ||
      beforeMarker.split('\n').every((line) => !line.trim() || isQuietBotResult(line))
    ) {
      return summary || null
    }
  }
  const trailing = afterMetadata.split('\n')
  if (trailing.some((line) => line.trim() && !isQuietBotResult(line))) {
    const rawTail = trimBlankLines(trailing)
    const cleaned = cleanTail?.(rawTail)
    return cleaned === undefined ? stripQuietBotMarker(rawTail) : cleaned
  }
  return summary || null
}

import { isQuietBotResult, stripQuietBotMarker } from '../../../bot-quiet-result'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import { parseAgentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'

const REQUEST_OPEN = '<USER_REQUEST>'
const REQUEST_CLOSE = '</USER_REQUEST>'
const METADATA_OPEN = '<ADDITIONAL_METADATA>'
const METADATA_CLOSE = '</ADDITIONAL_METADATA>'
const BANNER_HEADER =
  /^──── From: .+ \((?:status|dispatch|worker_done|merge_ready|escalation|handoff|decision_gate|question|heartbeat)\) ────$/
const SUBJECT_PREFIX = 'Subject: '
const BANNER_SEPARATOR = '─'.repeat(60)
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
const TRUNCATION_MARKER = /\n\[Orca: output truncated — \d+ bytes total, digest [0-9a-f]+\]$/

function trimBlankLines(lines: string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start++
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end--
  }
  return lines.slice(start, end).join('\n')
}

function isNote(line: string, prefix: string): boolean {
  return line.startsWith(prefix) && line.endsWith(']')
}

function isMailPadding(line: string): boolean {
  return !line.trim() || isNote(line, '[Agent mail. ') || isNote(line, '[Orca: ')
}

function isMailBannerAt(lines: string[], index: number): boolean {
  return Boolean(lines[index + 1]?.startsWith(SUBJECT_PREFIX)) && BANNER_HEADER.test(lines[index]!)
}

function mailBodyEnd(lines: string[], start: number, end: number): number {
  if (end > start && isNote(lines[end - 1]!, ITEM_HINT)) {
    end--
  }
  const action = lines[end - 1]
  if (
    end > start &&
    action?.endsWith(']') &&
    (FOLLOW_UP.test(action) || action === '[For your information: there is nothing to answer]')
  ) {
    end--
  }
  if (end > start && lines[end - 1]!.endsWith(']')) {
    for (let index = end - 1; index >= start; index--) {
      const line = lines[index]!
      if (line.startsWith(PAYLOAD_PREFIX)) {
        // A complete single-line field cannot open a multiline payload.
        return index === end - 1 || !line.endsWith(']') ? index : end
      }
    }
  }
  return end
}

function firstMailBannerIndex(lines: string[]): number {
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (!line.trim()) {
      index++
      continue
    }
    if (!isNote(line, '[Orca: ')) {
      break
    }
    const fence = lines[++index]
    if (fence && /^<{3,}$/.test(fence)) {
      const close = lines.indexOf('>'.repeat(fence.length), index + 1)
      if (close === -1) {
        return -1
      }
      index = close + 1
    }
  }
  return isMailBannerAt(lines, index) ? index : -1
}

function closedFenceLines(lines: string[], start: number): Uint8Array {
  const fenced = new Uint8Array(lines.length)
  let opener: string | undefined
  let fenceStart = start
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!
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

function findMailRequestClose(lines: string[], start: number, fenced: Uint8Array) {
  let previous = start
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!
    const column = line.indexOf(REQUEST_CLOSE)
    if (column === -1) {
      continue
    }
    if (!fenced[index]) {
      let end = index
      let beforeClose = line.slice(0, column).trimEnd()
      while (end > previous && !beforeClose) {
        beforeClose = lines[--end]!.trimEnd()
      }
      while (end > previous && isMailPadding(beforeClose)) {
        beforeClose = lines[--end]!
      }
      if (beforeClose === BANNER_SEPARATOR && !fenced[end]) {
        return { line: index, column, end }
      }
    }
    // Each candidate only scans the lines since the last tag.
    previous = index + 1
  }
  return undefined
}

function summarizeMailRequest(
  lines: string[],
  index: number,
  end: number,
  fenced: Uint8Array
): string {
  const banners: string[] = []
  while (index < end) {
    const subject = collapseRepeatedReplyPrefixes(lines[index + 1]!.slice(SUBJECT_PREFIX.length))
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
    const body = trimBlankLines(lines, bodyStart, mailBodyEnd(lines, bodyStart, index))
    banners.push([subject, body].filter(Boolean).join('\n\n'))
    index = nextBanner
  }
  return banners.join('\n\n---\n\n')
}

export function antigravityMailEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  const { body } = item
  if (
    body.kind !== 'message' ||
    body.role !== 'assistant' ||
    body.blocks.length !== 1 ||
    !isRootAgentJournalItem(item)
  ) {
    return undefined
  }
  const [first] = body.blocks
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return undefined
  }
  const { text } = first
  if (!text.includes(REQUEST_OPEN) || !text.includes('Subject:') || !text.includes('──── From:')) {
    return undefined
  }
  const identity = parseAgentJournalItemKey(item.itemId)
  if (
    identity?.provider !== 'legacy' ||
    identity.agent !== 'antigravity' ||
    !/^step:\d+$/.test(identity.recordId)
  ) {
    return undefined
  }

  const normalized = text.replace(/\r\n?/g, '\n')
  const openIndex = normalized.indexOf(REQUEST_OPEN)
  const prefix = normalized.slice(0, openIndex)
  if (
    prefix.trim()
      ? !isQuietBotResult(prefix)
      : /\t| {4}/.test(prefix.slice(prefix.lastIndexOf('\n') + 1))
  ) {
    return undefined
  }
  const start = openIndex + REQUEST_OPEN.length
  const lines = normalized.slice(start).split('\n')
  const firstBanner = firstMailBannerIndex(lines)
  if (firstBanner === -1) {
    return undefined
  }
  const fenced = closedFenceLines(lines, firstBanner)
  const close = findMailRequestClose(lines, firstBanner + 2, fenced)
  if (!close) {
    return undefined
  }
  const summary = summarizeMailRequest(lines, firstBanner, close.end, fenced)
  let tailStart = start + close.column + REQUEST_CLOSE.length
  for (let index = 0; index < close.line; index++) {
    tailStart += lines[index]!.length + 1
  }

  let afterMetadata = normalized.slice(tailStart)
  const tail = afterMetadata.trimStart()
  if (tail.startsWith(METADATA_OPEN)) {
    const metadataEnd = tail.indexOf(METADATA_CLOSE, METADATA_OPEN.length)
    if (metadataEnd === -1) {
      return TRUNCATION_MARKER.test(tail) ? summary || null : undefined
    }
    afterMetadata = tail.slice(metadataEnd + METADATA_CLOSE.length)
  }
  const trailing = afterMetadata.split('\n')
  return trailing.some((line) => line.trim() && !isQuietBotResult(line))
    ? stripQuietBotMarker(trimBlankLines(trailing))
    : summary || null
}

import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import { mailPayloadDisplayText } from './mail-payload-display-text'

export const MAIL_BANNER_HEADER =
  /^\u2500{4} From: .+ \((?:status|dispatch|worker_done|merge_ready|escalation|handoff|decision_gate|question|heartbeat)\) \u2500{4}$/
export const MAIL_SUBJECT_PREFIX = 'Subject: '
export const MAIL_BANNER_SEPARATOR = '\u2500'.repeat(60)
export const MAIL_PAYLOAD_PREFIX = '[Payload: '
export const MAIL_ITEM_HINT_PREFIX = '[This worker was started for item '
export const MAIL_AGENT_PREFIX = '[Agent mail. '
export const MAIL_ORCA_NOTE_PREFIX = '[Orca: '
export const MAIL_FOLLOW_UP =
  /^\[(?:Reply: |To give this worker more work: |Its follow-up .+ is running; to message it: |To start more work on .+: |To start a new worker: |To answer its sender: )/

const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})/
const LEGACY_GUIDANCE = new Set([
  '[Inspection only: reply and acknowledgment are unavailable.]',
  '[Use only the supported legacy action shown below.]',
  '[This bounded recovery replay may already have been seen. Use only the action shown below.]'
])

/** Extract the lone text block from a message whose other blocks are only image attachments. */
export function singleMailTextBlockIndex(blocks: readonly NativeChatBlock[]): number {
  let index = -1
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!
    if (block.type === 'image-ref') {
      continue
    }
    if (block.type !== 'text' || index !== -1) {
      return -1
    }
    index = i
  }
  return index
}

export function singleMailTextBlock(blocks: readonly NativeChatBlock[]): string | undefined {
  const index = singleMailTextBlockIndex(blocks)
  const block = index === -1 ? undefined : blocks[index]
  return block?.type === 'text' ? block.text : undefined
}

export function isClosedMailNote(line: string, prefix: string): boolean {
  return line.startsWith(prefix) && line.endsWith(']')
}

export function isMailPaddingLine(line: string, shortened: boolean): boolean {
  if (!line.trim()) {
    return true
  }
  if (isClosedMailNote(line, MAIL_AGENT_PREFIX) || isClosedMailNote(line, MAIL_ORCA_NOTE_PREFIX)) {
    return true
  }
  return shortened && (line.startsWith(MAIL_AGENT_PREFIX) || line.startsWith(MAIL_ORCA_NOTE_PREFIX))
}

export function isMailBannerAt(lines: readonly string[], index: number): boolean {
  return (
    Boolean(lines[index + 1]?.startsWith(MAIL_SUBJECT_PREFIX)) &&
    MAIL_BANNER_HEADER.test(lines[index]!)
  )
}

export function computeMailFencedLines(lines: readonly string[]): Uint8Array {
  const fenced = new Uint8Array(lines.length)
  let opener: string | undefined
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const match = FENCE_MARKER.exec(line)
    if (match) {
      const marker = match[1]!
      const suffix = line.slice(match[0].length)
      if (opener !== undefined) {
        fenced[i] = 1
        if (marker[0] === opener[0] && marker.length >= opener.length && /^[ \t]*$/.test(suffix)) {
          opener = undefined
        }
        continue
      }
      if (marker[0] === '~' || (marker[0] === '`' && !suffix.includes('`'))) {
        opener = marker
        fenced[i] = 1
        continue
      }
    }
    if (opener !== undefined) {
      fenced[i] = 1
    }
  }
  return fenced
}

function trimBlankLines(lines: readonly string[], start = 0, end = lines.length): string {
  while (start < end && !lines[start]!.trim()) {
    start += 1
  }
  while (end > start && !lines[end - 1]!.trim()) {
    end -= 1
  }
  return lines.slice(start, end).join('\n')
}

function stripBannerTail(
  lines: readonly string[],
  start: number,
  end: number,
  fenced: Uint8Array,
  shortened: boolean
): { bodyEnd: number; payloadDisplay: string | null } {
  while (end > start && isMailPaddingLine(lines[end - 1]!, shortened)) {
    end -= 1
  }
  if (end > start && !fenced[end - 1] && isClosedMailNote(lines[end - 1]!, MAIL_ITEM_HINT_PREFIX)) {
    end -= 1
  }
  const action = lines[end - 1]
  if (
    end > start &&
    !fenced[end - 1] &&
    action &&
    ((action.endsWith(']') &&
      (MAIL_FOLLOW_UP.test(action) ||
        action === '[For your information: there is nothing to answer]')) ||
      (shortened && MAIL_FOLLOW_UP.test(action)))
  ) {
    end -= 1
  }
  let payloadDisplay: string | null = null
  if (end > start && !fenced[end - 1]) {
    for (let index = end - 1; index >= start; index -= 1) {
      if (fenced[index]) {
        continue
      }
      const line = lines[index]!
      if (!line.startsWith(MAIL_PAYLOAD_PREFIX)) {
        continue
      }
      const lastLine = lines[end - 1]!
      const isComplete = lastLine.endsWith(']') && (index === end - 1 || !line.endsWith(']'))
      if (!isComplete && !shortened) {
        break
      }
      const rawBlock = lines.slice(index, end).join('\n')
      const inner = isComplete
        ? rawBlock.slice(MAIL_PAYLOAD_PREFIX.length, -1)
        : rawBlock.slice(MAIL_PAYLOAD_PREFIX.length)
      payloadDisplay = mailPayloadDisplayText(inner, { truncated: !isComplete })
      end = index
      break
    }
  }
  return { bodyEnd: end, payloadDisplay }
}

/** Fallback banner parser for mail whose content offsets are missing, historical, or invalid.
 *  Returns undefined for non-banner text (such as pointer notices). */
export function fallbackOrchestrationMailDisplayText(
  text: string,
  shortened = false
): string | undefined {
  const limit = shortened && text.endsWith('…') ? text.length - 1 : text.length
  const normalized = text.slice(0, limit).replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  let index = 0
  while (index < lines.length && isMailPaddingLine(lines[index]!, false)) {
    index += 1
  }
  if (!isMailBannerAt(lines, index)) {
    return undefined
  }
  const fenced = computeMailFencedLines(lines)
  const banners: string[] = []
  while (index < lines.length && isMailBannerAt(lines, index)) {
    const subject = collapseRepeatedReplyPrefixes(
      lines[index + 1]!.slice(MAIL_SUBJECT_PREFIX.length)
    ).trim()
    index += 2
    while (
      index < lines.length &&
      (LEGACY_GUIDANCE.has(lines[index]!) || isClosedMailNote(lines[index]!, '[Supported action: '))
    ) {
      index += 1
    }
    const bodyStart = index
    let nextBanner = lines.length
    while (index < lines.length) {
      if (lines[index] === MAIL_BANNER_SEPARATOR && !fenced[index]) {
        let next = index + 1
        while (next < lines.length && isMailPaddingLine(lines[next]!, shortened)) {
          next += 1
        }
        nextBanner = next
        break
      }
      index += 1
    }
    const { bodyEnd, payloadDisplay } = stripBannerTail(lines, bodyStart, index, fenced, shortened)
    const body = trimBlankLines(lines, bodyStart, bodyEnd)
    const entry = [subject, body, payloadDisplay].filter(Boolean).join('\n\n')
    if (entry) {
      banners.push(entry)
    }
    index = nextBanner
  }
  if (banners.length === 0) {
    return shortened ? '…' : ''
  }
  return banners.join('\n\n---\n\n') + (shortened ? '\n\n…' : '')
}

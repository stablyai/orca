import type { OrchestrationMailMessage } from '../../journal/agent-session-message-source'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import { joinMailBodyAndPayload, mailPayloadDisplayText } from './mail-payload-display-text'

const SUBJECT_PREFIX = 'Subject: '
const BANNER_TYPE_RE = /\(([a-z_]+)\) ────$/

export function orchestrationMailType(text: string, subjectStart: number): string | null {
  const prefixStart = subjectStart - SUBJECT_PREFIX.length
  if (prefixStart < 1 || !text.startsWith(SUBJECT_PREFIX, prefixStart)) {
    return null
  }
  const newlineBeforeSubject = prefixStart - 1
  if (text[newlineBeforeSubject] !== '\n') {
    return null
  }
  const prevNewline = text.lastIndexOf('\n', newlineBeforeSubject - 1)
  const headerLine = text.slice(prevNewline + 1, newlineBeforeSubject)
  const match = BANNER_TYPE_RE.exec(headerLine)
  return match?.[1] ?? null
}

/** Historical envelopes are fixed here so later agent-instruction changes cannot change the cut. */
function historicalMailText(text: string, mail: OrchestrationMailMessage): string | undefined {
  const headerEnd = text.indexOf('\n')
  const prefix = `──── From: ${mail.from.toUpperCase()} (${mail.from})`
  const header = text.slice(0, headerEnd)
  if (
    !header.startsWith(prefix) ||
    !/^(?: \[(?:URGENT|HIGH)\])? \((?:status|dispatch|worker_done|merge_ready|escalation|handoff|decision_gate|question|heartbeat)\) ────$/.test(
      header.slice(prefix.length)
    ) ||
    !text.startsWith('Subject: ', headerEnd + 1) ||
    !text.endsWith(`\n${'─'.repeat(60)}`)
  ) {
    return undefined
  }
  const separatorStart = text.lastIndexOf('\n')
  const replyStart = text.lastIndexOf('\n', separatorStart - 1)
  const reply = text.slice(replyStart + 1, separatorStart)
  const match =
    /^\[Reply: orca(?:-dev|-ide)? orchestration reply --id (\S+)(?: --from \S+)? --body "\.\.\."\]$/.exec(
      reply
    )
  if (match?.[1] !== mail.messageId || replyStart < headerEnd + 10) {
    return undefined
  }
  return collapseRepeatedReplyPrefixes(text.slice(headerEnd + 1 + 'Subject: '.length, replyStart))
}

export function orchestrationMailDisplayText(
  text: string,
  mail: OrchestrationMailMessage,
  shortened: boolean
): string | undefined {
  if (!mail.content) {
    return historicalMailText(text, mail)
  }
  const parts: string[] = []
  const limit = shortened && text.endsWith('…') ? text.length - 1 : text.length
  let previousEnd = 0
  for (const field of ['subject', 'body', 'payload'] as const) {
    const range = mail.content[field]
    if (!range) {
      continue
    }
    const [start, end] = range
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previousEnd ||
      end < start ||
      (!shortened && end > limit)
    ) {
      return undefined
    }
    previousEnd = end
    if (start >= limit) {
      continue
    }
    const fieldText = text.slice(start, Math.min(end, limit))
    const value = field === 'subject' ? collapseRepeatedReplyPrefixes(fieldText) : fieldText
    const shown =
      value && field === 'payload'
        ? mailPayloadDisplayText(
            value,
            end <= limit && orchestrationMailType(text, mail.content.subject[0]) === 'worker_done'
          )
        : value
    if (shown) {
      if (field === 'payload' && parts.length > 0) {
        return joinMailBodyAndPayload(parts.join('\n\n'), shown) + (shortened ? '\n\n…' : '')
      }
      parts.push(shown)
    }
  }
  return parts.join('\n\n') + (shortened ? '\n\n…' : '')
}

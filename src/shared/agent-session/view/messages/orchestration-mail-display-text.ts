import type { OrchestrationMailMessage } from '../../journal/agent-session-message-source'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import { mailPayloadDisplayText } from './mail-payload-display-text'
import { fallbackOrchestrationMailDisplayText } from './orchestration-mail-banner-fallback'

export {
  fallbackOrchestrationMailDisplayText,
  singleMailTextBlock
} from './orchestration-mail-banner-fallback'

export function orchestrationMailContentDisplayText(
  text: string,
  mail: OrchestrationMailMessage,
  shortened: boolean
): string | undefined {
  if (!mail.content) {
    return undefined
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
    const truncated = shortened && end > limit
    const fieldText = text.slice(start, Math.min(end, limit))
    const value = field === 'subject' ? collapseRepeatedReplyPrefixes(fieldText) : fieldText
    const shown =
      value && field === 'payload' ? mailPayloadDisplayText(value, { truncated }) : value
    if (shown) {
      parts.push(shown)
    }
  }
  return parts.join('\n\n') + (shortened ? '\n\n…' : '')
}

export function orchestrationMailDisplayText(
  text: string,
  mail: OrchestrationMailMessage,
  shortened: boolean
): string | undefined {
  return (
    orchestrationMailContentDisplayText(text, mail, shortened) ??
    fallbackOrchestrationMailDisplayText(text, shortened)
  )
}

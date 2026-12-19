import type { NotificationDispatchRequest } from './notification-settings-types'
import { sliceAtGraphemeCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { markdownPlainText } from '../markdown/markdown-plain-text'

export const NOTIFICATION_BODY_PREVIEW_MAX_LENGTH = 180
export const NOTIFICATION_MARKDOWN_SCAN_LIMIT = 4_096

const DESKTOP_TITLE_BUDGET = 44
let sentences: Intl.Segmenter | undefined

// Remove a trailing link fragment only after a complete sentence, never a partial action.
export function beforeClippedNotificationLink(text: string): string | undefined {
  const link = text.lastIndexOf('[')
  if (link <= 0 || !/^\[[^\]\n]*(?:\]\((?:https?:\/\/|\/)[^\s)]*|…)$/u.test(text.slice(link))) {
    return undefined
  }
  const prefix = markdownPlainText(text.slice(0, link))
  return /\p{Sentence_Terminal}$/u.test(prefix) ? prefix : undefined
}

/** Preserve a single closing question, with an explicit cut if the action alone exceeds the budget. */
export function notificationQuestion(text: string | null | undefined): string | undefined {
  // Inspect the original boundaries before plain-text conversion discards quote and code markers.
  if (
    !text ||
    text.length <= NOTIFICATION_BODY_PREVIEW_MAX_LENGTH ||
    text.length > NOTIFICATION_MARKDOWN_SCAN_LIMIT ||
    !/[?？؟][*_~\s]*$/u.test(text) ||
    /[<>`|"“”]|~~~|^(?: {4}|\t)|[:：]\s*[\r\n]|https?:\/\/\S*\?/mu.test(text)
  ) {
    return undefined
  }
  // Markdown joins soft wraps inside a paragraph. A single line can be just the second choice.
  const raw = text.trimEnd().replace(/\r\n?/g, '\n')
  const paragraphs = raw.split(/\n(?:[ \t]*\n)+/u)
  const priorText = paragraphs.at(-2)?.trimEnd()
  if (priorText && !/\p{Sentence_Terminal}[*_~]*$/u.test(priorText)) {
    return undefined
  }
  const paragraph = paragraphs.at(-1) ?? ''
  const line = markdownPlainText(paragraph)
  if (!/^[^?？؟]*[?？؟]$/u.test(line)) {
    return undefined
  }
  let start = 0
  if (line.length > NOTIFICATION_BODY_PREVIEW_MAX_LENGTH || paragraph.includes('\n')) {
    if (typeof Intl.Segmenter !== 'function') {
      return undefined
    }
    sentences ??= new Intl.Segmenter(undefined, { granularity: 'sentence' })
    const parts = sentences.segment(line)
    start = parts.containing(line.length - 1)?.index ?? 0
    // A title or an initialism can look like the end of the question's first half.
    while (start > 0) {
      const prior = parts.containing(start - 1)
      if (!prior || !/(?:^|\s)(?:\p{Lu}\p{Ll}{0,2}\.|(?:\p{L}\.){2,})\s*$/u.test(prior.segment)) {
        break
      }
      start = prior.index
    }
  }
  const question = line.slice(start).trim()
  // Do not surface paths, URLs, hidden markup or examples from beyond the shared preview.
  if (/[/\\<>[\]@：:]|[\u202a-\u202e\u2066-\u2069]/u.test(question)) {
    return undefined
  }
  return question.length <= NOTIFICATION_BODY_PREVIEW_MAX_LENGTH
    ? question
    : `${sliceAtGraphemeCodeUnitLimit(question, NOTIFICATION_BODY_PREVIEW_MAX_LENGTH - 1).trimEnd()}…`
}

// Reserve room for the translated verdict before clipping the less useful workspace context.
export function desktopAgentTitle(
  args: NotificationDispatchRequest,
  original: string,
  status: string
): string {
  const name = typeof args.desktopTabLabel === 'string' ? args.desktopTabLabel.trim() : ''
  // An unhydrated workspace catalog can substitute the live command for its label.
  if (!name && args.worktreeLabel && args.worktreeLabel === args.terminalTitle?.trim()) {
    return status
  }
  const tab = name && !status.startsWith(`${name} `) ? name : undefined
  if (!tab && original.length <= DESKTOP_TITLE_BUDGET) {
    return original
  }
  const label = (tab || args.worktreeLabel || args.repoLabel)?.replace(/\s+/g, ' ').trim()
  const available = DESKTOP_TITLE_BUDGET - status.length - 3
  if (!label || available < 5) {
    return status
  }
  const context =
    label.length <= available
      ? label
      : `${sliceAtGraphemeCodeUnitLimit(label, available - 1).trimEnd()}…`
  return `${context} - ${status}`
}

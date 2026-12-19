import type { NotificationDispatchRequest } from './notification-settings-types'
import { sliceAtGraphemeCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { markdownPlainText } from '../markdown/markdown-plain-text'

export const NOTIFICATION_BODY_PREVIEW_MAX_LENGTH = 180
export const NOTIFICATION_MARKDOWN_SCAN_LIMIT = 4_096

const DESKTOP_TITLE_BUDGET = 44
let sentences: Intl.Segmenter | undefined

/** Keep an intact, single closing question when the introductory text would crowd it out. */
export function notificationQuestion(text: string | null | undefined): string | undefined {
  if (
    !text ||
    text.length <= NOTIFICATION_BODY_PREVIEW_MAX_LENGTH ||
    text.length > NOTIFICATION_MARKDOWN_SCAN_LIMIT ||
    !/[?？؟][*_~\s]*$/u.test(text) ||
    /```|~~~|<[@#!]|https?:\/\/\S*\?/u.test(text)
  ) {
    return undefined
  }
  const plain = markdownPlainText(text)
  if (!/^[^?？؟]*[?？؟]$/u.test(plain)) {
    return undefined
  }
  if (plain.length <= NOTIFICATION_BODY_PREVIEW_MAX_LENGTH) {
    return plain
  }
  if (typeof Intl.Segmenter !== 'function') {
    return undefined
  }
  sentences ??= new Intl.Segmenter(undefined, { granularity: 'sentence' })
  const question = sentences
    .segment(plain)
    .containing(plain.length - 1)
    ?.segment.trim()
  return question && question.length <= NOTIFICATION_BODY_PREVIEW_MAX_LENGTH ? question : undefined
}

// Reserve room for the translated verdict before clipping the less useful workspace context.
export function desktopAgentTitle(
  args: NotificationDispatchRequest,
  original: string,
  status: string
): string {
  const name = args.desktopTabLabel?.trim()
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

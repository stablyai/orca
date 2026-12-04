import type { BotItem } from './bot-items'

export type GroupItemSubtitleLabels = {
  homeChat: string
  chatFallback: string
  fromSender: (sender: string) => string
}

export type GroupItemSubtitle = {
  /** Concise second line shown under the item title in a merged group list. */
  text: string
  /** Full uncollapsed subtitle for tooltip when the chat title was shortened or truncated. */
  tooltip: string | null
}

const MAX_SENDER_LENGTH = 40
const MIN_OVERLAP_LENGTH = 8

function normalizeForCompare(value: string): string {
  return value
    .trim()
    .replace(/[.…]+$/u, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function parseSenderPrefixedTitle(rawTitle: string): { sender: string; subject: string } | null {
  const colonIndex = rawTitle.indexOf(':')
  if (colonIndex <= 0 || colonIndex > MAX_SENDER_LENGTH) {
    return null
  }
  const sender = rawTitle.slice(0, colonIndex).trim()
  const subject = rawTitle.slice(colonIndex + 1).trim()
  if (!sender || !subject || sender.includes('\n') || sender.includes('/')) {
    return null
  }
  // Avoid matching URLs like https://... or timestamps like 12:30.
  if (rawTitle[colonIndex + 1] !== ' ') {
    return null
  }
  return { sender, subject }
}

function duplicatesItemTitle(subject: string, itemTitle: string): boolean {
  const normalizedSubject = normalizeForCompare(subject)
  const normalizedTitle = normalizeForCompare(itemTitle)
  if (!normalizedSubject || !normalizedTitle) {
    return false
  }
  if (normalizedSubject === normalizedTitle) {
    return true
  }
  const shorterLength = Math.min(normalizedSubject.length, normalizedTitle.length)
  if (shorterLength < MIN_OVERLAP_LENGTH) {
    return false
  }
  return normalizedTitle.includes(normalizedSubject) || normalizedSubject.includes(normalizedTitle)
}

/** Formats the secondary line of an outside-group row in a merged Group Items list so the
 *  responsible bot is readable up front and redundant `<sender>: <item title>` prefixes collapse.
 *  Items created directly in the group's own chats omit the second line. */
export function formatGroupItemSubtitle({
  ownerName,
  itemTitle,
  chat,
  outsideGroup,
  labels
}: {
  ownerName: string
  itemTitle: string
  chat: Pick<BotItem['chat'], 'kind' | 'title'>
  outsideGroup: boolean
  labels: GroupItemSubtitleLabels
}): GroupItemSubtitle | null {
  if (!outsideGroup) {
    return null
  }
  const owner = ownerName.trim()
  if (chat.kind === 'home') {
    const text = owner ? `${owner} · ${labels.homeChat}` : labels.homeChat
    return { text, tooltip: null }
  }
  const rawTitle = (chat.title ?? '').trim()
  if (!rawTitle) {
    const text = owner ? `${owner} · ${labels.chatFallback}` : labels.chatFallback
    return { text, tooltip: null }
  }
  const parsed = parseSenderPrefixedTitle(rawTitle)
  if (parsed && duplicatesItemTitle(parsed.subject, itemTitle)) {
    const origin = labels.fromSender(parsed.sender)
    const text = owner ? `${owner} · ${origin}` : origin
    const full = owner ? `${owner} · ${rawTitle}` : rawTitle
    return { text, tooltip: full }
  }
  const text = owner ? `${owner} · ${rawTitle}` : rawTitle
  return { text, tooltip: text }
}

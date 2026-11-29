import { isBotCreatedKickoffPreview } from '../bot-created-kickoff'
import type { BotChatRow } from './bot-chat-row'

/** A chat's last message as its row's one muted line: links keep their label, code ticks, emphasis,
 *  heading and list marks drop, and table rows go, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  return markdown
    .split('\n')
    .filter((line) => !/^\s*\|/.test(line))
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ''))
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A chat row's preview: the last reply, else the last ask. The kickoff's "Getting set up" reads as
 *  the Home's state, so a Home a reset replaced, now an ordinary chat, doesn't keep showing it. */
export function botChatRowPreview(
  row: Pick<BotChatRow, 'home' | 'lastAsked' | 'lastSaid'>
): string {
  const asked =
    !row.home && row.lastAsked !== null && isBotCreatedKickoffPreview(row.lastAsked)
      ? null
      : row.lastAsked
  return botChatPreviewText(row.lastSaid ?? asked ?? '')
}

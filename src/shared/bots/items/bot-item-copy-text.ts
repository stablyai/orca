// Plain-text Markdown for copying an item: its number and title, description, done means, closing or
// waiting note, and comments in time order.
import type { Bot } from '../../bot-types'
import { isNativeChatPastedImagePath } from '../../native-chat/attachments/native-chat-image-label'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { botItemActorName, showsBotItemSenderHeader } from './bot-item-actor-name'
import { botItemAskOf, botItemAskText } from './bot-item-ask'
import { botItemCommentFiles } from './bot-item-comment-files'
import {
  botItemCommentImages,
  formatBotItemNumber,
  type BotItem,
  type BotItemEvent
} from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

function cleanCommentText(text: string, imageCount: number): string {
  return botItemCommentFiles(stripSentImagePromptMarkers(text, imageCount)).words.trim()
}

function commentImageNames(event: BotItemEvent, t: Translate): string {
  return botItemCommentImages(event.data)
    .map(({ name }) =>
      name.trim() && !isNativeChatPastedImagePath(name)
        ? `[${name.trim()}]`
        : `[${t('components.native-chat.composer.pastedImageLabel', 'Pasted image')}]`
    )
    .join('\n')
}

function formatBotItemCommentCopyBody(event: BotItemEvent, t: Translate): string {
  const images = botItemCommentImages(event.data)
  const ask = botItemAskOf(event.data)
  if (ask) {
    const context = ask.context ? cleanCommentText(ask.context, images.length) : ''
    return botItemAskText({
      ...ask,
      context: context || undefined
    }).trim()
  }
  const rawText = typeof event.data.text === 'string' ? event.data.text : ''
  return cleanCommentText(rawText, images.length) || commentImageNames(event, t)
}

/** Formats an item and its loaded comments as plain-text Markdown for the clipboard. */
export function formatBotItemCopyText(
  item: BotItem,
  events: readonly BotItemEvent[],
  t: Translate,
  options?: {
    viewer?: Pick<Bot, 'shareViewer'>
    viewerAccountId?: string | null
  }
): string {
  const title = item.title.trim()
  const number = formatBotItemNumber(item.number)
  const sections: string[] = [title ? `# ${number} ${title}` : `# ${number}`]

  const description = item.description?.trim()
  if (description) {
    sections.push(description)
  }

  const doneMeans = item.doneMeans?.trim()
  if (doneMeans) {
    sections.push(`${t('bots.items.field.doneMeans', 'Done means')}: ${doneMeans}`)
  }

  const closeNote =
    item.status === 'done' || item.status === 'canceled' ? item.closeNote?.trim() : ''
  if (closeNote) {
    const closeLabel =
      item.status === 'canceled'
        ? t('bots.items.view.canceledNote', 'Canceled:')
        : t('bots.items.view.doneNote', 'Done:')
    sections.push(`${closeLabel} ${closeNote}`)
  }

  const waitText = item.status === 'waiting' ? item.wait?.text.trim() : ''
  if (waitText) {
    sections.push(`${t('bots.items.activity.waitingOn', 'Waiting on')}: ${waitText}`)
  }

  const comments: string[] = []
  // Event order can differ from time order when the host's clock moves back; Activity sorts by time.
  const commented = events.filter((event) => event.kind === 'commented').sort((a, b) => a.at - b.at)
  for (const event of commented) {
    const body = formatBotItemCommentCopyBody(event, t)
    if (!body) {
      continue
    }
    if (showsBotItemSenderHeader(event.actor)) {
      const author = botItemActorName(
        event,
        item,
        t,
        options?.viewer,
        options?.viewerAccountId
      ).trim()
      comments.push(author ? `**${author}**\n\n${body}` : body)
    } else {
      comments.push(body)
    }
  }

  if (comments.length > 0) {
    sections.push(`## ${t('bots.items.view.activity', 'Activity')}`, ...comments)
  }

  return sections.join('\n\n')
}

// Plain-text Markdown for copying an item: its number and title, description, done means, closing or
// waiting note, and comments in time order.
import type { Bot } from '../../bot-types'
import { isNativeChatPastedImagePath } from '../../native-chat/attachments/native-chat-image-label'
import {
  chatTextAttachmentName,
  isChatAttachmentStorePath,
  nativeChatTextAttachmentParts
} from '../../native-chat/attachments/native-chat-text-attachment-references'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { botItemActorName, showsBotItemSenderHeader } from './bot-item-actor-name'
import { botItemAskOf, botItemAskText, botItemQuestionShape } from './bot-item-ask'
import { botItemCommentFiles } from './bot-item-comment-files'
import {
  botItemCommentImages,
  formatBotItemNumber,
  type BotItem,
  type BotItemCommentImage,
  type BotItemEvent
} from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

function commentFileName(path: string, t: Translate): string {
  return `[${chatTextAttachmentName(path, t('components.native-chat.composer.pastedTextLabel', 'Pasted text'))}]`
}

function commentImageName({ name }: BotItemCommentImage, t: Translate): string {
  return name.trim() && !isNativeChatPastedImagePath(name)
    ? `[${name.trim()}]`
    : `[${t('components.native-chat.composer.pastedImageLabel', 'Pasted image')}]`
}

/** As its card reads: the words, its images and files by name, then its questions. */
function formatBotItemCommentCopyBody(event: BotItemEvent, t: Translate): string {
  const images = botItemCommentImages(event.data)
  const ask = botItemAskOf(event.data)
  const { words, files } = botItemCommentFiles(
    stripSentImagePromptMarkers(botItemQuestionShape(event.data).body, images.length)
  )
  const imagePaths = new Set(images.map((image) => image.path))
  const attachments = [
    ...images.map((image) => commentImageName(image, t)),
    ...files.filter((path) => !imagePaths.has(path)).map((path) => commentFileName(path, t))
  ].join('\n')
  const questions = ask
    ? nativeChatTextAttachmentParts(
        botItemAskText({ ...ask, context: undefined }),
        true,
        isChatAttachmentStorePath
      )
        .map((part) => (part.path ? commentFileName(part.path, t) : part.text))
        .join('')
    : ''
  return [words.trim(), attachments, questions.trim()].filter(Boolean).join('\n\n')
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

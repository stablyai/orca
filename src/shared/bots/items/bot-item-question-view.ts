import { botItemQuestionLine, botItemQuestionShape, type BotItemDecision } from './bot-item-ask'
import { botItemCommentImages, type BotItemChatKind, type BotItemCommentImage } from './bot-items'

/** Needs you: the agent's comment asking the owner, carried on the item for list rows and hover cards. */
export type BotItemQuestion = {
  eventId: string
  text: string
  gist?: string
  decisions?: BotItemDecision[]
  images?: BotItemCommentImage[]
  /** Multi-question ask where an earlier comment already answered at least one line. */
  partiallyAnswered?: true
  /** The bot's other chat that asked; absent when the item's own chat did, and from older hosts. */
  askedIn?: { id: string; kind: BotItemChatKind }
}

/** The open question as views get it with the item, so list rows and hover cards never wait on its
 *  event page: its words, its body's first line as a gist, its question lines, and attached images. */
export function botItemQuestionView(
  eventId: string,
  data: Record<string, unknown>,
  partiallyAnswered = false
): BotItemQuestion {
  const shape = botItemQuestionShape(data)
  const images = botItemCommentImages(data)
  return {
    eventId,
    text: typeof data.text === 'string' ? data.text : '',
    gist: botItemQuestionLine(shape.body),
    ...(shape.decisions.length > 0 ? { decisions: shape.decisions } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(partiallyAnswered ? { partiallyAnswered: true as const } : {})
  }
}

import { ellipsizeCodeUnits } from '../../text/surrogate-safe-text-slice'
import {
  botItemAskText,
  botItemQuestionLine,
  botItemQuestionShape,
  type BotItemAsk,
  type BotItemDecision
} from './bot-item-ask'
import {
  botItemCommentImages,
  type BotItem,
  type BotItemCommentImage,
  type BotItemEvent
} from './bot-items'
import { botItemHostWaitingAsk } from './bot-item-question-answers'

/** Needs you: the agent's comment asking the owner, carried on the item for list rows and hover cards. */
export type BotItemQuestion = {
  eventId: string
  /** Who asked and when: the item may have been handed on since. Absent from older hosts. */
  asked?: Pick<BotItemEvent, 'actor' | 'at'>
  text: string
  gist?: string
  decisions?: BotItemDecision[]
  images?: BotItemCommentImage[]
  /** Multi-question ask where an earlier comment already answered at least one line. */
  partiallyAnswered?: true
}

/** The open question as views get it with the item, so list rows and hover cards never wait on its
 *  event page: its words, its body's first line as a gist, its question lines, and attached images. */
export function botItemQuestionView(
  eventId: string,
  data: Record<string, unknown>,
  partiallyAnswered = false,
  asked?: BotItemQuestion['asked']
): BotItemQuestion {
  const shape = botItemQuestionShape(data)
  const images = botItemCommentImages(data)
  return {
    eventId,
    ...(asked ? { asked } : {}),
    text: typeof data.text === 'string' ? data.text : '',
    gist: botItemQuestionLine(shape.body),
    ...(shape.decisions.length > 0 ? { decisions: shape.decisions } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(partiallyAnswered ? { partiallyAnswered: true as const } : {})
  }
}

/** One item with a page of its events. `openAsk`: the unanswered questions of an ask older than the
 *  item's own question. Absent when there is none, and from older hosts. */
export type BotItemShown = {
  item: BotItem
  events: BotItemEvent[]
  openAsk?: { eventId: string; questions: string[] }
}

/** A question as one short quoted line that nothing in it can end; empty when it has no words. */
export function quotedBotItemQuestion(text: string): string {
  const line = botItemQuestionLine(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
  return line && JSON.stringify(ellipsizeCodeUnits(line, 140))
}

/** The question's own comment, rebuilt from the item, for a view that has not read its event yet. */
export function botItemQuestionEvent(item: BotItem, question: BotItemQuestion): BotItemEvent {
  const ask = question.decisions?.length ? askOfDecisions(question.decisions) : null
  // `text` is the body followed by the decisions as text; only the body is its context.
  const rest = ask ? botItemAskText(ask) : ''
  const context = question.text.endsWith(rest)
    ? question.text.slice(0, question.text.length - rest.length).trim()
    : question.gist
  const asked = question.asked ?? {
    actor: { kind: 'bot' as const, botId: item.owner.botId, chatId: item.chat.id },
    at: item.updatedAt
  }
  return {
    id: question.eventId,
    kind: 'commented',
    data: {
      text: question.text,
      ...(ask ? { ask: { ...ask, ...(context ? { context } : {}) } } : {}),
      ...(question.images ? { images: question.images } : {})
    },
    ...asked
  }
}

/** The question an unread item's page can show by itself. Null while the item lacks what its card
 *  shows: who asked (older hosts) or the answers some of its lines already have; or while an older ask is open. */
export function botItemEarlyQuestion(item: BotItem): BotItemEvent[] | null {
  const question = item.status === 'needs_you' ? item.question : null
  return question?.asked &&
    !question.partiallyAnswered &&
    (item.waitingAsk ?? question.eventId) === question.eventId
    ? [botItemQuestionEvent(item, question)]
    : null
}

export type BotItemChatQuestion = {
  item: BotItem
  question: BotItemQuestion
  askId: string
}

/** The Needs you asks waiting on the owner in one chat, from the bot's Needs you list. */
export function botItemChatQuestions(
  items: readonly BotItem[],
  chatId: string | null | undefined
): BotItemChatQuestion[] {
  if (!chatId) {
    return []
  }
  return items.flatMap((item) => {
    const question = item.question
    if (item.status !== 'needs_you' || item.chat.id !== chatId || !question) {
      return []
    }
    const askId = botItemHostWaitingAsk(item)
    if (askId !== question.eventId || (!question.text.trim() && !question.decisions?.length)) {
      return []
    }
    return [{ item, question, askId }]
  })
}

export type BotItemChatAskHistory =
  | { state: 'ready'; events: readonly BotItemEvent[]; synthetic: boolean }
  | { state: 'waiting'; events: readonly BotItemEvent[] }

/** The events a chat card answers from: the loaded history once it holds the ask, a rebuilt
 *  question event before any history lands, or waiting for older history on a partially answered ask. */
export function botItemChatAskHistory(
  events: readonly BotItemEvent[],
  question: BotItemQuestion,
  fallback: BotItemEvent
): BotItemChatAskHistory {
  if (events.some((event) => event.id === question.eventId)) {
    return { state: 'ready', events, synthetic: false }
  }
  if (!question.partiallyAnswered) {
    return { state: 'ready', events: [fallback], synthetic: true }
  }
  return { state: 'waiting', events }
}

/** Whether older activity should load before answering: the ask is not in the newest page yet. */
export function botItemChatAskNeedsEarlier(
  events: readonly BotItemEvent[],
  question: BotItemQuestion,
  eventsRead: boolean,
  hasEarlier: boolean
): boolean {
  return eventsRead && hasEarlier && !events.some((event) => event.id === question.eventId)
}

function askOfDecisions(decisions: readonly BotItemDecision[]): BotItemAsk {
  return {
    questions: decisions.map((decision) => {
      const recommended = decision.replies.findIndex((reply) => reply.recommended)
      return {
        prompt: decision.question,
        options: decision.replies.map(({ label, detail }) => ({
          label,
          ...(detail ? { detail } : {})
        })),
        ...(recommended !== -1 ? { recommended } : {}),
        ...(decision.multi ? { multi: true as const } : {})
      }
    })
  }
}

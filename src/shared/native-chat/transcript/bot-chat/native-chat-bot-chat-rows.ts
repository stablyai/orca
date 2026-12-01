// What a bot's chat does with each row: item bookkeeping leaves it (the item page keeps it), an item
// the bot asked the owner about draws as its Needs you card, background updates (other agents' mail,
// worker reports and starts, automation runs and notices, terse cards) fold together, and the rest
// (the owner's words, the bot's turns, prompts, failures) draws as it always has and ends a fold.
// Mail carries no recipient, so no bot mail counts as addressed to the owner: it all folds.
import type { NativeChatMessage } from '../../native-chat-types'
import type {
  BotItemNoteEntry,
  BotItemNoteItem,
  BotItemNoteView
} from '../../../bots/bot-item-note'
import { botAct } from '../../../bots/bot-item-note-acts'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf,
  type NativeChatBotCardKind
} from '../../bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../notices/native-chat-notice'

export type NativeChatBotChatRowKind = 'hidden' | 'ask' | 'update' | 'kept'

/** Terse cards that report rather than ask: they fold as updates. */
const UPDATE_CARDS: ReadonlySet<NativeChatBotCardKind> = new Set(['memoryUpdated', 'toolAdded'])

function byItem(entries: readonly BotItemNoteEntry[]): BotItemNoteEntry[][] {
  const items = new Map<string, BotItemNoteEntry[]>()
  for (const entry of entries) {
    const group = items.get(entry.uid)
    if (group) {
      group.push(entry)
    } else {
      items.set(entry.uid, [entry])
    }
  }
  return [...items.values()]
}

export type NativeChatBotAskedItem = BotItemNoteItem & {
  question: string
  questionId?: string
}

export type NativeChatBotQuestionCard = NativeChatBotAskedItem &
  ({ kind: 'open' | 'unavailable' } | { kind: 'answered'; answer: string })

const askedByNote = new WeakMap<BotItemNoteView, readonly NativeChatBotAskedItem[]>()

/** The items a note says the bot (or another of its chats or agents) asked the owner about, each as
 *  of its last event; the owner's own notes ask nothing. */
export function nativeChatBotNoteAskedItems(
  note: BotItemNoteView
): readonly NativeChatBotAskedItem[] {
  let asked = askedByNote.get(note)
  if (!asked) {
    asked =
      note.by === 'owner'
        ? []
        : byItem(note.entries).flatMap((entries) => {
            const exact = entries.flatMap((entry) =>
              entry.event === 'commented' && entry.question
                ? [
                    {
                      uid: entry.uid,
                      number: entry.number,
                      title: entry.title,
                      status: entry.status,
                      questionId: entry.question.id,
                      question: entry.question.text
                    }
                  ]
                : []
            )
            if (exact.length || botAct(entries).act !== 'ask') {
              return exact
            }
            const last = entries.at(-1)!
            const comment = entries.findLast((entry) => entry.event === 'commented')
            return [
              {
                uid: last.uid,
                number: last.number,
                title: last.title,
                status: last.status,
                question: comment?.event === 'commented' && comment.text ? comment.text : last.title
              }
            ]
          })
    askedByNote.set(note, asked)
  }
  return asked
}

/** Pair only recorded answers with their exact question on the same item. Later notes can
 * supersede a question, but a legacy comment or status never proves it was answered. */
export function nativeChatBotQuestionCards(
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, readonly NativeChatBotQuestionCard[]> {
  const latest = new Map<string, string | null>()
  const answers = new Map<string, Map<string, string>>()
  for (const { botItemNote: note } of messages) {
    if (!note) {
      continue
    }
    for (const entry of note.entries) {
      if (entry.event === 'status' && entry.to !== 'needs_you') {
        latest.set(entry.uid, null)
      }
      if (note.by === 'owner' && entry.event === 'commented' && entry.answers) {
        const byQuestion = answers.get(entry.uid) ?? new Map<string, string>()
        byQuestion.set(entry.answers, entry.text)
        answers.set(entry.uid, byQuestion)
      }
    }
    for (const item of nativeChatBotNoteAskedItems(note)) {
      latest.set(item.uid, item.questionId ?? null)
    }
  }
  const cards = new Map<string, readonly NativeChatBotQuestionCard[]>()
  for (const { id, botItemNote: note } of messages) {
    const asked = note ? nativeChatBotNoteAskedItems(note) : []
    if (asked.length) {
      cards.set(
        id,
        asked.map((item) => {
          const answer = item.questionId ? answers.get(item.uid)?.get(item.questionId) : undefined
          return answer !== undefined
            ? { ...item, kind: 'answered', answer }
            : {
                ...item,
                kind:
                  item.questionId && latest.get(item.uid) === item.questionId
                    ? 'open'
                    : 'unavailable'
              }
        })
      )
    }
  }
  return cards
}

/** What the bot's chat does with `message`, read from the row alone. A failed worker's mail is
 *  told by the chat's workers, which the fold reads itself. */
export function nativeChatBotChatRowKind(message: NativeChatMessage): NativeChatBotChatRowKind {
  const note = message.botItemNote
  if (note) {
    return nativeChatBotNoteAskedItems(note).length > 0 ? 'ask' : 'hidden'
  }
  if (message.queued || message.automationRunNotStarted) {
    return 'kept'
  }
  if (message.role === 'user') {
    if (message.from?.senders.some((sender) => sender.toConversation)) {
      return 'kept'
    }
    // Another agent's mail or Task, or an automation's run; never a person's words.
    return message.from !== undefined || message.automationRun !== undefined ? 'update' : 'kept'
  }
  if (message.agentStart || message.automationSaved || message.waitEnded) {
    return 'update'
  }
  const card = nativeChatBotMessageCardOf(message)
  if (card) {
    return UPDATE_CARDS.has(card.kind) ? 'update' : 'kept'
  }
  if (message.role !== 'system') {
    return 'kept'
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  if (!notice || notice.failure) {
    return 'kept'
  }
  const noticeCard = nativeChatBotCardOf(notice)
  if (noticeCard) {
    return UPDATE_CARDS.has(noticeCard.kind) ? 'update' : 'kept'
  }
  // A run that couldn't finish is a failure, which stays on its own row.
  return notice.automationResult?.outcome === 'finished' ? 'update' : 'kept'
}

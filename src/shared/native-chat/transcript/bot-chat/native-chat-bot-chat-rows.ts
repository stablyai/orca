// What a bot's chat does with each row: the owner's own item notes (comments, answers, moves) stay
// visible and end a fold like their chat messages; the bot's own item notes (questions, comments,
// status changes, done/cancel) and background updates (other agents' mail, worker reports and
// starts, automation runs and notices, reporting cards) fold together; the rest (the owner's words,
// the bot's turns, prompts, action cards, failures) draws as it always has and ends a fold.
// Mail carries no recipient, so no bot mail counts as addressed to the owner: it all folds.
import type { NativeChatMessage } from '../../native-chat-types'
import type { BotItemNoteEntry, BotItemNoteView } from '../../../bots/bot-item-note'
import { botAct } from '../../../bots/bot-item-note-acts'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf,
  type NativeChatBotCardKind
} from '../../bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../notices/native-chat-notice'

export type NativeChatBotChatRowKind = 'hidden' | 'update' | 'kept'

/** Fold rule for every card kind: reports fold as updates; cards asking the owner to act stay. */
export const NATIVE_CHAT_BOT_CARD_ROW_KIND: Record<NativeChatBotCardKind, 'update' | 'kept'> = {
  memoryUpdated: 'update',
  toolAdded: 'update',
  importDone: 'update',
  botRequest: 'update',
  sentSessionRequest: 'update',
  connectorOffer: 'kept',
  importPlan: 'kept',
  googleSetup: 'kept',
  composioSetup: 'kept',
  createOffer: 'kept',
  webhook: 'kept'
}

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

export type NativeChatBotAskedItem = {
  uid: string
  question: string
  questionId?: string
}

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
                question: comment?.event === 'commented' && comment.text ? comment.text : last.title
              }
            ]
          })
    askedByNote.set(note, asked)
  }
  return asked
}

/** Whether a note records the owner's answer to an item question (new `answers` field, or an
 *  old-format transcript note pairing an owner comment with a move out of Needs you). */
export function nativeChatBotNoteIsAnswer(note: BotItemNoteView): boolean {
  if (note.by !== 'owner') {
    return false
  }
  if (note.entries.some((entry) => entry.event === 'commented' && Boolean(entry.answers))) {
    return true
  }
  return byItem(note.entries).some(
    (entries) =>
      entries.some((entry) => entry.event === 'commented') &&
      entries.some((entry) => entry.event === 'status' && entry.from === 'needs_you')
  )
}

/** What the bot's chat does with `message`, read from the row alone. A failed worker's mail is
 *  told by the chat's workers, which the fold reads itself. */
export function nativeChatBotChatRowKind(message: NativeChatMessage): NativeChatBotChatRowKind {
  const note = message.botItemNote
  if (note) {
    if (note.entries.length === 0 && !note.run?.length) {
      return 'hidden'
    }
    return note.by === 'owner' ? 'kept' : 'update'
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
    return NATIVE_CHAT_BOT_CARD_ROW_KIND[card.kind]
  }
  if (message.role !== 'system') {
    return 'kept'
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  if (notice?.failure) {
    return 'kept'
  }
  const cardBlock =
    notice ??
    message.blocks.find((block) => block.type === 'text' && nativeChatBotCardOf(block) !== null)
  const noticeCard = cardBlock && cardBlock.type === 'text' ? nativeChatBotCardOf(cardBlock) : null
  if (noticeCard) {
    // A refused/unsent request is a failure, so it stays on its own row.
    if (
      noticeCard.kind === 'botRequest' &&
      (!noticeCard.value.messageId || noticeCard.value.refusal)
    ) {
      return 'kept'
    }
    return NATIVE_CHAT_BOT_CARD_ROW_KIND[noticeCard.kind]
  }
  if (!notice) {
    return 'kept'
  }
  // A run that couldn't finish is a failure, which stays on its own row.
  return notice.automationResult?.outcome === 'finished' ? 'update' : 'kept'
}

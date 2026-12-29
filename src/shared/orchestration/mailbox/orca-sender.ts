import { BOT_ITEM_MAIL_SENDER } from '../../bots/items/bot-item-mail-sender'
import { QUESTION_MAIL_SENDER } from '../../owner-messages/owner-message'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from './background-wake-sender'

const ORCA_SENDERS = {
  'item-mail': { from: BOT_ITEM_MAIL_SENDER, takesReplies: false },
  'side-chat-notice': { from: BOT_SIDE_CHAT_NOTICE_SENDER, takesReplies: true },
  'question-answer': { from: QUESTION_MAIL_SENDER, takesReplies: false }
} as const

export type OrcaSenderMail = keyof typeof ORCA_SENDERS

const senders = Object.values(ORCA_SENDERS)
const RESERVED: ReadonlySet<string> = new Set(senders.map(({ from }) => from))
const SENDER_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(ORCA_SENDERS).map(([mark, { from }]) => [mark, from])
)
const NO_REPLY: ReadonlySet<string> = new Set(
  senders.filter(({ takesReplies }) => !takesReplies).map(({ from }) => from)
)

export function isReservedOrcaSender(from: string): boolean {
  return RESERVED.has(from)
}

export function mayWriteAs(from: string, mark: string | undefined): boolean {
  return !RESERVED.has(from) || (mark !== undefined && SENDER_OF.get(mark) === from)
}

export function isOrcaSender(from: string): boolean {
  return NO_REPLY.has(from)
}

// The senders only Orca writes as. A caller naming one is refused, so each kind of Orca's own mail is
// one row here: its `orcaAuthored` mark, its sender, and whether a reply to that sender reaches anyone.
import { BOT_ITEM_MAIL_SENDER } from '../../bots/items/bot-item-mail-sender'
import { QUESTION_MAIL_SENDER } from '../../owner-messages/owner-message'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from './background-wake-sender'

const ORCA_SENDERS = {
  'item-mail': { from: BOT_ITEM_MAIL_SENDER, takesReplies: false },
  'side-chat-notice': { from: BOT_SIDE_CHAT_NOTICE_SENDER, takesReplies: true },
  'question-answer': { from: QUESTION_MAIL_SENDER, takesReplies: false }
} as const

/** Mail Orca writes as one of its own senders. */
export type OrcaSenderMail = keyof typeof ORCA_SENDERS

const senders = Object.values(ORCA_SENDERS)
// Not the `orca:` prefix: `from` is caller-chosen, and only these named senders are refused.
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

/** Each of Orca's own senders is open only to its own kind of mail. */
export function mayWriteAs(from: string, mark: string | undefined): boolean {
  return !RESERVED.has(from) || (mark !== undefined && SENDER_OF.get(mark) === from)
}

/** Orca's own item and question mail have no mailbox: a reply to one reaches nobody. */
export function isOrcaSender(from: string): boolean {
  return NO_REPLY.has(from)
}

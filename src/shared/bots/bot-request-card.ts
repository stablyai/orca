// The card a bot request leaves in the originating chat: who it went to, as a
// question or a handoff, and how it ended, or why it wasn't sent. Older clients and the phone paint
// its `text` as a plain line.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'

export const BOT_REQUEST_CARD_PRESENTATION = 'bot-request'

/** How long an ask waits for its result after it is sent; the asked bot often accepts at once and
 *  reports hours later. */
export const BOT_ASK_WAIT_HOURS = 24

/** Whether a request card still rereads its outcome: until it has one, and for the wait after it was
 *  sent, since a result can follow the acceptance. An older answered card stays as it is. */
export function botRequestCardRereads(
  settled: boolean,
  sentAt: number | null,
  now: number
): boolean {
  return !settled || sentAt === null || now - sentAt < BOT_ASK_WAIT_HOURS * 3_600_000
}

export const BotRequestCardSchema = lazyZodSchema(() =>
  z.object({
    toBotId: z.string().min(1),
    toBotName: z.string().min(1).max(200),
    purpose: z.enum(['question', 'handoff']),
    subject: z.string().max(300),
    /** The request's mail; absent when Orca refused to send it. */
    messageId: z.string().min(1).optional(),
    /** Why it wasn't sent: a bot-request refusal code. */
    refusal: z.string().min(1).max(80).optional(),
    /** Sent to an agent on a computer paired to this host (`send --on-client`): that computer, by its
     *  installation id and name. An older client drops it and shows the plain line. */
    client: z
      .object({ installationId: z.string().min(1), computer: z.string().max(200) })
      .optional()
  })
)

export type BotRequestCard = z.infer<typeof BotRequestCardSchema>

/** How a sent request stands, as Orca recorded it; null while nothing has. */
export type BotRequestCardOutcome = 'answered' | 'posted' | 'unanswered' | 'dropped' | null

/** What the card reads: the outcome, the answer, the mail that carried them, and the chat it was sent to. */
export type BotRequestCardReading = {
  outcome: BotRequestCardOutcome
  answer: string | null
  mailIds: string[]
  /** The receiving bot's chat the request was mailed to; absent from hosts before it. */
  chatId?: string | null
  /** The bot whose own Home may also show this direct reply beside the incoming mail. */
  homeReplyBotId?: string
  /** An ask to a paired computer's agent: that agent's name as its answer gave it. */
  botName?: string
  /** Receiving host confirmed the request was admitted into its bot mailbox; absent from older hosts. */
  delivered?: boolean
}

/** The line a client that can't draw the card shows instead. */
export function botRequestCardText(card: BotRequestCard): string {
  const computer = card.client ? card.client.computer.trim() || 'a paired computer' : null
  const to = computer ? `${card.toBotName} on ${computer}` : card.toBotName
  if (!card.messageId) {
    return `Not sent to ${to}: ${card.subject}`
  }
  return card.purpose === 'question'
    ? `Asked ${to}: ${card.subject}`
    : `Handed to ${to}: ${card.subject}`
}

export function botRequestCardBody(
  card: BotRequestCard
): AgentJournalPlainStatusItem & { botRequest: BotRequestCard } {
  return {
    kind: 'status',
    text: botRequestCardText(card),
    presentation: BOT_REQUEST_CARD_PRESENTATION,
    botRequest: card
  }
}

/** The card on a journal item, or null when it carries none or one this build can't read. */
export function botRequestCardOf(body: AgentJournalItemBody): BotRequestCard | null {
  if (!('botRequest' in body)) {
    return null
  }
  const parsed = BotRequestCardSchema.safeParse(body.botRequest)
  return parsed.success ? parsed.data : null
}

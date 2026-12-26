import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'

export const PeerMailMessageType = lazyZodSchema(() =>
  z.enum(['status', 'handoff', 'question', 'dispatch', 'merge_ready'])
)

const LINE = lazyZodSchema(() => z.string().max(500))

/** The most agents a paired computer names on a pull as ones this Orca's agents may ask. */
export const PAIRED_CLIENT_BOTS_MAX = 100

/** A label is words: one that is itself an address would name and open an agent on the receiving Orca. */
export function peerSenderLabel(label: string): string {
  const word = label.trim()
  const address =
    !/\s/.test(word) &&
    (isTerminalHandle(word) || /^(?:orca_session_id|dispatch|run|task):/.test(word))
  return address ? `Agent ${word}` : label
}

/** Who sent peer mail, from the sending Orca's own records; the receiver shows it beside `senderLabel`. */
export const PeerMailSender = lazyZodSchema(() =>
  z.object({
    name: LINE.nullable(),
    agent: z.string().min(1).max(64).optional(),
    /** The sending Orca's computer name. */
    computer: LINE,
    /** The sending Orca's persisted host installation id; an older Orca omits it. */
    hostId: LINE.min(1).optional(),
    /** The sender's chat or terminal address on the sending Orca, which opens it there. */
    address: LINE.min(1).optional(),
    bot: z.object({ id: LINE, name: LINE, avatar: LINE.nullable() }).optional()
  })
)
export type PeerMailSender = z.infer<typeof PeerMailSender>

/** Agent mail one Orca carries to an agent on a paired Orca, inside a conversation the sender's Orca opened. */
export const PeerMailDeliverParams = lazyZodSchema(() =>
  z.object({
    conversationId: requiredString('Missing conversation ID'),
    messageId: requiredString('Missing message ID'),
    to: requiredString('Missing --to'),
    senderLabel: requiredString('Missing sender label').transform(peerSenderLabel),
    subject: requiredString('Missing --subject'),
    body: OptionalString,
    type: PeerMailMessageType.optional(),
    priority: z.enum(['normal', 'high', 'urgent']).optional(),
    threadId: OptionalString,
    /** The message this replies to; an older Orca omits it. */
    replyTo: OptionalString,
    /** With a `bot:` address: one of that bot's chats, or `new`; resolved by the receiving Orca. */
    chat: OptionalString,
    /** With `chat`: the bot's Home Chat takes it once that chat takes no mail, as a room asks a member
     *  in the chat it joined with; an older Orca ignores it. */
    homeOnceClosed: z.literal(true).optional(),
    /** With a `bot:` address: an item number of that bot's. */
    item: OptionalString,
    /** With `item`: files the sender uploaded to this Orca's attachment store for the item's chat. */
    attachments: z.array(z.string().min(1).max(4096)).max(30).optional(),
    sender: PeerMailSender.optional(),
    /** Whom the sending turn acts for, read by the receiver one by one so it drops a kind it doesn't
     *  know; an older Orca omits it. */
    askers: z.array(z.unknown()).max(100).optional()
  })
)

/** A paired computer that takes asks from this Orca's agents, named on each of its pulls. Its
 *  pulls in one `session` keep it listening until a pull's caller goes away or it leaves. */
export const PeerMailClientAsksPull = lazyZodSchema(() =>
  z.object({
    session: z.string().min(1).max(100),
    /** Its persisted host installation id: what `--on-client` and a mention token name it by. */
    installationId: z.string().min(1).max(100),
    name: LINE,
    /** The fingerprint this Orca saw for it under its last pairing, when that pairing was replaced. */
    previousPairing: z.string().min(1).max(200).optional(),
    /** Its agents a person always lets this Orca's agents ask, so `orca bot list` here can name
     *  them; an older computer omits it, and a malformed list is dropped, never the pull. */
    bots: z
      .array(z.object({ id: z.string().regex(/^[\w-]{1,100}$/), name: LINE }))
      .max(PAIRED_CLIENT_BOTS_MAX)
      .optional()
      .catch(undefined),
    /** It allows more agents than `bots` could name. */
    moreBots: z.boolean().optional().catch(undefined),
    /** Ends the session now; the pull answers at once. */
    leave: z.boolean().optional()
  })
)

/** The opening Orca pulls replies queued for its conversations; waits up to waitMs for one. */
export const PeerMailPullParams = lazyZodSchema(() =>
  z.object({
    waitMs: OptionalFiniteNumber,
    /** Conversations it could not read and is waiting to retry: their items neither return nor end the wait. */
    holdBack: z.array(z.string()).max(50).optional(),
    checkWorkerReports: z.boolean().optional(),
    clientAsks: PeerMailClientAsksPull.optional()
  })
)

/** One queued item on the wire, pulled from or returned to a paired Orca. */
export const PeerMailItem = lazyZodSchema(() =>
  z.object({
    conversationId: z.string(),
    sequence: z.number().int().positive(),
    messageId: z.string(),
    kind: z.string().optional(),
    payload: z.string()
  })
)

export const PEER_WORKER_REPORT_PAGE_SIZE = 32

/** A relay cursor proves delivery only. The home checks these reports against its own mailbox. */
export const PeerWorkerReports = lazyZodSchema(() =>
  z
    .array(
      z.object({
        conversationId: LINE,
        messageId: LINE,
        dispatchId: LINE,
        homeRunId: LINE,
        peerRunId: LINE,
        sequence: z.number().int().positive()
      })
    )
    .max(PEER_WORKER_REPORT_PAGE_SIZE)
)
export type PeerWorkerReport = z.infer<typeof PeerWorkerReports>[number]

export const PulledPeerMail = lazyZodSchema(() =>
  z.object({
    items: z.array(PeerMailItem),
    workerReports: PeerWorkerReports.optional().catch(undefined)
  })
)

/** Replies and notices a paired computer owes asks from this Orca's agents, in the pull's item shape. */
export const PeerMailReturnParams = lazyZodSchema(() =>
  z.object({
    items: z.array(PeerMailItem).max(50)
  })
)

export const PeerMailAckParams = lazyZodSchema(() =>
  z.object({
    readReports: PeerWorkerReports.optional(),
    acknowledgments: z
      .array(
        z.object({
          conversationId: requiredString('Missing conversation ID'),
          throughSequence: z.number().int().nonnegative()
        })
      )
      .max(50)
  })
)

/** One reply on the wire: the fields the opening Orca stores as mail for its agent. */
export const PeerMailRelayPayload = lazyZodSchema(() =>
  z.object({
    senderLabel: z.string().min(1).transform(peerSenderLabel),
    /** The replier on the paired Orca, where a reply to this one goes. */
    fromAddress: z.string().min(1),
    subject: z.string(),
    body: z.string(),
    threadId: z.string().nullable(),
    /** The message this answers. Every reply an Orca sends names it; an older Orca omits it. */
    replyTo: LINE.optional(),
    sender: PeerMailSender.optional(),
    /** A bot's answer to a request the opening Orca sent, and what the asker does with it. */
    botAnswer: z.object({ requestId: LINE, view: z.record(z.string(), LINE) }).optional(),
    /** A notice that a request the opening Orca sent went unanswered; an older Orca ignores it. */
    notice: z.object({ requestId: LINE }).optional()
  })
)

/** An ask an agent here queued for a paired computer to pull: peer mail it delivers there, plus the
 *  chat the asker acts for, which that computer checks its introductions against. */
export const ClientAskPayload = lazyZodSchema(() =>
  PeerMailDeliverParams.omit({
    conversationId: true,
    messageId: true,
    attachments: true
  }).extend({
    rootSession: z.string().min(1).max(500)
  })
)

/** A reply an agent here sent to mail a paired computer's agent sent it, on the same conversation. */
export const ClientReplyPayload = lazyZodSchema(() =>
  z.object({
    senderLabel: z.string().min(1).transform(peerSenderLabel),
    /** The agent on that computer it answers. */
    to: z.string().min(1),
    subject: z.string(),
    body: z.string(),
    threadId: z.string().nullable(),
    /** The message this answers; an older Orca omits it. */
    replyTo: LINE.optional(),
    sender: PeerMailSender.optional()
  })
)

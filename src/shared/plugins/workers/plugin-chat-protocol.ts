import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/**
 * `orca.chat` on the worker fork channel: requests of the shared envelope (plugin-protocol.ts).
 * Everything a chat app plugin says is read here and nowhere else. Fields Orca does not know are
 * dropped, and a word it does not know never counts as a success or as more trust.
 */

/** host → worker. */
export const CHAT_WORKER_METHODS = {
  connect: 'chat.connect',
  send: 'chat.send',
  /** Also answers for a connect that failed or was given up: afterwards nothing of it is left. */
  close: 'chat.close'
} as const

/** worker → host: the plugin's `Chat`. */
export const CHAT_HOST_METHODS = { received: 'chat.received', status: 'chat.status' } as const

export const CHAT_CONNECT_TIMEOUT_MS = 60_000
export const CHAT_CALL_TIMEOUT_MS = 30_000
export const CHAT_CLOSE_TIMEOUT_MS = 5_000

const ID_MAX_LENGTH = 512
const LABEL_MAX_LENGTH = 200
const STATUS_TEXT_MAX_LENGTH = 1_000
/** Far above any chat app's own limit. A longer message is refused, never cut: it is an order. */
export const CHAT_MESSAGE_TEXT_MAX_LENGTH = 256 * 1024
const QUOTE_TEXT_MAX_LENGTH = 32 * 1024

const id = () => z.string().min(1).max(ID_MAX_LENGTH)
const cut = (limit: number) => z.string().transform((text) => sliceAtCodeUnitLimit(text, limit))
const time = () => z.number().nonnegative()
const connectionId = () => z.number().int().nonnegative()

/** A word of a fixed list; `unknown` is what a word outside the list counts as. */
function word<const T extends string>(known: readonly T[], unknown: T) {
  return z.string().transform((text): T => known.find((entry) => entry === text) ?? unknown)
}

const personSchema = lazyZodSchema(() =>
  z.object({
    id: id(),
    name: cut(LABEL_MAX_LENGTH).optional(),
    bot: z.boolean().optional()
  })
)

const incomingSchema = lazyZodSchema(() =>
  z.object({
    id: id(),
    chat: z.object({
      id: id(),
      kind: word(['direct', 'group'], 'group'),
      name: cut(LABEL_MAX_LENGTH).optional()
    }),
    thread: id().optional(),
    sender: personSchema,
    sentAt: time().optional(),
    text: z.string().max(CHAT_MESSAGE_TEXT_MAX_LENGTH),
    addressed: word(['me', 'others', 'nobody'], 'nobody'),
    replyTo: z
      .object({
        id: id(),
        sender: personSchema.optional(),
        text: cut(QUOTE_TEXT_MAX_LENGTH).optional()
      })
      .optional()
  })
)
export type ChatIncoming = z.infer<typeof incomingSchema>

export const chatReceivedParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), message: incomingSchema })
)

export const chatStatusParamsSchema = lazyZodSchema(() =>
  z.object({
    connection: connectionId(),
    report: z.object({
      state: word(['ok', 'disconnected', 'signed-out', 'blocked'], 'blocked'),
      text: cut(STATUS_TEXT_MAX_LENGTH).optional()
    })
  })
)
export type ChatStatus = z.infer<typeof chatStatusParamsSchema>['report']

/** What `connect` answered, without its functions: those stay in the worker. */
export const chatConnectedSchema = lazyZodSchema(() =>
  z.object({
    me: personSchema,
    server: id().optional(),
    limits: z.object({
      text: z.object({
        max: z.number().int().positive(),
        countIn: word(['characters', 'bytes'], 'bytes').default('characters')
      })
    })
  })
)
export type ChatConnected = z.infer<typeof chatConnectedSchema>

const sendResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('done'),
      // Why catch: the post is out, whatever else is wrong with the answer.
      id: id().optional().catch(undefined),
      thread: id().optional().catch(undefined),
      sentAt: time().optional().catch(undefined)
    }),
    z.object({ kind: z.literal('later'), afterMs: time().optional().catch(undefined) }),
    z.object({
      kind: z.literal('never'),
      why: z.enum(['expired', 'too-long', 'refused']).catch('refused'),
      text: cut(STATUS_TEXT_MAX_LENGTH).optional().catch(undefined)
    }),
    z.object({ kind: z.literal('unknown') })
  ])
)
export type ChatSendResult = z.infer<typeof sendResultSchema>

export function readChatSendResult(answer: unknown): ChatSendResult {
  const parsed = sendResultSchema.safeParse(answer)
  return parsed.success ? parsed.data : { kind: 'unknown' }
}

export type ChatOutgoing = {
  /** A UUID, the same when Orca tries again. */
  id: string
  chat: string
  thread?: string
  replyTo?: string
  text: string
}

export type ChatLogin = Record<string, string>

export const chatConnectParamsSchema = lazyZodSchema(() =>
  z.object({
    connection: connectionId(),
    app: z.string(),
    account: z.string(),
    login: z.record(z.string(), z.string())
  })
)
export const chatSendParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), post: z.unknown() })
)
export const chatCloseParamsSchema = lazyZodSchema(() => z.object({ connection: connectionId() }))

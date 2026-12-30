import { z } from 'zod'
import { isRecord } from '../../validation/record'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isSafeDisplayText, toSafeDisplayLine } from '../../text/display-text-safety'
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
  edit: 'chat.edit',
  remove: 'chat.remove',
  busy: 'chat.busy',
  download: 'chat.download',
  history: 'chat.history',
  openDirect: 'chat.openDirect',
  find: 'chat.find',
  isMember: 'chat.isMember',
  /** Also answers for a connect that failed or was given up: afterwards nothing of it is left. */
  close: 'chat.close'
} as const

/** The functions of a connection that a plugin may leave out. */
export const CHAT_OPTIONAL_CALLS = [
  'edit',
  'remove',
  'busy',
  'download',
  'history',
  'openDirect',
  'find',
  'isMember'
] as const
/** What a chat app may show besides the simple text. */
const CHAT_RICH_TEXT = ['tables', 'headings'] as const
export type ChatOptionalCall = (typeof CHAT_OPTIONAL_CALLS)[number]

/** worker → host: the plugin's `Chat`. Only `orca.chat` may send them, never `orca.host.call`. */
export const CHAT_HOST_METHODS = {
  received: 'chat.received',
  /** A message the worker could not read, so that Orca can tell the owner. */
  refused: 'chat.refused',
  pressed: 'chat.pressed',
  chatChanged: 'chat.chatChanged',
  status: 'chat.status'
} as const

export const CHAT_CONNECT_TIMEOUT_MS = 60_000
export const CHAT_CALL_TIMEOUT_MS = 30_000
export const CHAT_DOWNLOAD_TIMEOUT_MS = 60_000
export const CHAT_UPLOAD_TIMEOUT_MS = 120_000
export const CHAT_CLOSE_TIMEOUT_MS = 5_000

const ID_MAX_LENGTH = 512
const LABEL_MAX_LENGTH = 200
const FILE_ID_MAX_LENGTH = 4096
const MOST_FILES = 100
const MOST_TAGS = 100
const MOST_FORWARDED = 100
export const OWNER_TEXT_MAX_LENGTH = 1_000
/** Far above any chat app's own limit. A longer message is refused, never cut: it is an order. */
export const CHAT_MESSAGE_TEXT_MAX_LENGTH = 256 * 1024
const HISTORY_TEXT_MAX_LENGTH = 2_000
const MOST_EARLIER = 100
const MOST_FOUND = 50
const QUOTE_TEXT_MAX_LENGTH = 32 * 1024

/** Refused, not cleaned: two ids that differ only in what Orca took out would become one. */
const id = () =>
  z
    .string()
    .min(1)
    .max(ID_MAX_LENGTH)
    .refine(isSafeDisplayText, 'must not contain control or invisible characters')
/** A name as Orca shows it anywhere: one line, with nothing that hides or turns around text. */
const label = () =>
  z
    .string()
    .transform(
      (text) => sliceAtCodeUnitLimit(toSafeDisplayLine(text), LABEL_MAX_LENGTH) || undefined
    )
const cut = (limit: number) => z.string().transform((text) => sliceAtCodeUnitLimit(text, limit))
const time = () => z.number().nonnegative()
/** A new random handle for each try to connect, so that no call reaches another account. */
const connectionId = () => z.uuid()

/** A word of a fixed list; `unknown` is what a word outside the list counts as. */
function word<const T extends string>(known: readonly T[], unknown: T) {
  return z.string().transform((text): T => known.find((entry) => entry === text) ?? unknown)
}

export const chatPersonSchema = lazyZodSchema(() =>
  z.object({
    id: id(),
    name: label().optional(),
    handle: label().optional(),
    bot: z.boolean().optional()
  })
)

/** The id is often an address with a key in it. */
const fileSchema = lazyZodSchema(() =>
  z.object({ id: z.string().min(1).max(FILE_ID_MAX_LENGTH), name: label().optional() })
)
export type ChatFile = z.infer<typeof fileSchema>
const files = () => z.array(fileSchema).max(MOST_FILES).optional()

const tagsSchema = lazyZodSchema(() =>
  z
    .array(
      z.object({
        offset: z.number().int().nonnegative(),
        length: z.number().int().positive(),
        person: id()
      })
    )
    .max(MOST_TAGS)
)
/** Where a text names a person, counted like a JavaScript string. */
export type ChatTag = z.infer<typeof tagsSchema>[number]

/** The app may know only the name of whoever wrote it, and not which message it was. */
const quoteSchema = lazyZodSchema(() =>
  z.object({
    id: id().optional(),
    sender: chatPersonSchema.partial({ id: true }).optional(),
    text: cut(QUOTE_TEXT_MAX_LENGTH).optional(),
    files: files()
  })
)

const placeSchema = lazyZodSchema(() =>
  z.object({
    id: id(),
    kind: word(['direct', 'group'], 'group'),
    name: label().optional()
  })
)

/** Of what is said about a chat: a name that Orca cannot read must not hide that it is a group. */
const toldPlaceSchema = lazyZodSchema(() =>
  placeSchema.extend({ name: label().optional().catch(undefined) })
)

const incomingSchema = lazyZodSchema(() =>
  z.object({
    id: id(),
    chat: placeSchema,
    thread: id().optional(),
    sender: chatPersonSchema,
    sentAt: time().optional(),
    text: z.string().max(CHAT_MESSAGE_TEXT_MAX_LENGTH),
    // Why catch: without them the names in the text are plain words.
    tags: tagsSchema.optional().catch(undefined),
    files: files(),
    addressed: word(['me', 'others', 'nobody'], 'nobody'),
    replyTo: quoteSchema.optional(),
    threadStart: quoteSchema.required({ id: true }).optional(),
    /** Never the sender's own words: they answer no question and allow nothing. Required, so that no
     *  plugin puts them into `text` without a thought. */
    forwarded: z.array(quoteSchema).max(MOST_FORWARDED)
  })
)
export type ChatIncoming = z.infer<typeof incomingSchema>

export const chatReceivedParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), message: incomingSchema })
)

const refusalSchema = lazyZodSchema(() =>
  z.object({
    /** Which chat it was in, if that could be read. */
    chat: id().optional().catch(undefined),
    /** The message called it a group. */
    isGroup: z.literal(true).optional().catch(undefined),
    why: z.enum(['too-long', 'unreadable']).catch('unreadable'),
    detail: cut(OWNER_TEXT_MAX_LENGTH)
  })
)
export type ChatRefusal = z.infer<typeof refusalSchema>

const messageAtSchema = lazyZodSchema(() =>
  z.object({ chat: id(), thread: id().optional(), message: id() })
)
const pressSchema = lazyZodSchema(() =>
  z.object({ id: id(), at: messageAtSchema, button: id(), sender: chatPersonSchema })
)
/** Somebody pressed a button under a post. */
export type ChatPress = z.infer<typeof pressSchema>
export const readChatPress = (press: unknown): ChatPress => pressSchema.parse(press)

export const chatPressedParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), press: pressSchema })
)
/** `note`: only for who pressed. `post`: the whole post from now on. */
export type ChatPressed = { note?: string; post?: ChatChange }

const chatChangedSchema = lazyZodSchema(() =>
  z.discriminatedUnion('what', [
    z.object({
      what: z.literal('moved'),
      chat: toldPlaceSchema.refine(({ kind }) => kind === 'group', 'only a group can move'),
      from: id()
    }),
    z.object({
      what: z.literal('grown'),
      chat: toldPlaceSchema.refine(({ kind }) => kind === 'group', 'it is a group from now on')
    }),
    z.object({ what: z.enum(['joined', 'left']), chat: toldPlaceSchema })
  ])
)
/** `moved`: the group has a new id, and `from` is the old one. `grown`: somebody joined a chat of two.
 *  Orca uses only these. */
export type ChatPlaceChange = z.infer<typeof chatChangedSchema>
export const readChatPlaceChange = (change: unknown): ChatPlaceChange =>
  chatChangedSchema.parse(change)
export const chatChangedParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), change: chatChangedSchema })
)

export const chatRefusedParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), refusal: refusalSchema })
)

export function readChatIncoming(message: unknown): ChatIncoming | { refusal: ChatRefusal } {
  try {
    return parseChatIncoming(message)
  } catch {
    // A field of a library's own object threw when it was read.
    return { refusal: { why: 'unreadable', detail: 'message: its fields could not be read' } }
  }
}

function parseChatIncoming(message: unknown): ChatIncoming | { refusal: ChatRefusal } {
  const parsed = incomingSchema.safeParse(message)
  if (parsed.success) {
    return parsed.data
  }
  const [issue] = parsed.error.issues
  const place = z.object({ chat: z.object({ id: id() }) }).safeParse(message)
  const known = z.object({ chat: placeSchema.pick({ kind: true }) }).safeParse(message)
  return {
    refusal: {
      chat: place.data?.chat.id,
      ...(known.data?.chat.kind === 'group' ? { isGroup: true as const } : {}),
      why: issue?.code === 'too_big' && issue.path.join('.') === 'text' ? 'too-long' : 'unreadable',
      detail: `${issue?.path.join('.') || 'message'}: ${issue?.message}`
    }
  }
}

// A text for the owner stays whole here: `createOwnerText` needs all of it to find the secrets.
const ownerText = () => z.string().optional().catch(undefined)

export const chatStatusSchema = lazyZodSchema(() =>
  z.object({
    state: word(['ok', 'disconnected', 'signed-out', 'blocked'], 'blocked'),
    text: ownerText()
  })
)
export type ChatStatus = z.infer<typeof chatStatusSchema>

export const chatStatusParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), report: chatStatusSchema })
)

/** What `connect` answered, without its functions: those stay in the worker. */
const chatConnectedSchema = lazyZodSchema(() =>
  z.object({
    me: chatPersonSchema,
    server: id().optional(),
    /** Which of `CHAT_OPTIONAL_CALLS` it has. */
    can: z.array(z.string()).default([]),
    limits: z.object({
      text: z.object({
        max: z.number().int().positive(),
        countIn: word(['characters', 'bytes'], 'bytes').default('characters'),
        /** Words that a newer plugin knows and this Orca does not are left out. */
        rich: z
          .array(z.string())
          .transform((shown) => CHAT_RICH_TEXT.filter((kind) => shown.includes(kind)))
          .optional(),
        mentions: z.boolean().optional()
      }),
      files: z.object({ maxBytes: z.number().int().positive() }).optional(),
      buttons: z.object({ max: z.number().int().positive() }).optional(),
      writesFirst: z.boolean().optional()
    })
  })
)
export type ChatConnected = z.infer<typeof chatConnectedSchema>

export function readChatConnected(answer: unknown): ChatConnected {
  const parsed = chatConnectedSchema.safeParse(answer)
  if (parsed.success) {
    return parsed.data
  }
  const [issue] = parsed.error.issues
  throw new Error(
    `connect() returned a wrong ${issue?.path.join('.') || 'value'}: ${issue?.message}`
  )
}

/** Of a history. One that Orca cannot read is left out: none of them is an order. */
const historySchema = lazyZodSchema(() =>
  z.array(z.unknown()).transform((messages) =>
    messages.slice(-MOST_EARLIER).flatMap((message): ChatIncoming[] => {
      const { data } = incomingSchema.safeParse(message)
      return data
        ? [{ ...data, text: sliceAtCodeUnitLimit(data.text, HISTORY_TEXT_MAX_LENGTH) }]
        : []
    })
  )
)

/** What a search found; one that Orca cannot read is left out. */
const found = <T>(schema: () => z.ZodType<T>) =>
  z
    .array(z.unknown())
    .transform((entries) =>
      entries.slice(0, MOST_FOUND).flatMap((entry) => schema().safeParse(entry).data ?? [])
    )

const sendResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('done'),
      // Why catch: the post is out, whatever else is wrong with the answer.
      id: id().optional().catch(undefined),
      thread: id().optional().catch(undefined),
      sentAt: time().optional().catch(undefined),
      messages: historySchema.optional().catch(undefined),
      chat: id().optional().catch(undefined),
      member: z.boolean().optional().catch(undefined),
      people: found(() => chatPersonSchema)
        .optional()
        .catch(undefined),
      chats: found(() => toldPlaceSchema)
        .optional()
        .catch(undefined),
      /** More groups were found than `chats` has: too many, or one that Orca could not read. */
      isCut: z.literal(true).optional().catch(undefined)
    }),
    z.object({ kind: z.literal('later'), afterMs: time().optional().catch(undefined) }),
    z.object({
      kind: z.literal('never'),
      why: z.enum(['expired', 'too-long', 'gone', 'refused']).catch('refused'),
      text: ownerText()
    }),
    /** The group has this new id, and nothing was done in the old one. */
    z.object({ kind: z.literal('moved'), to: id() }),
    z.object({ kind: z.literal('unknown') })
  ])
)
export type ChatSendResult = z.infer<typeof sendResultSchema>
/** What is left once Orca went after a chat that has a new id. */
export type ChatDone = Exclude<ChatSendResult, { kind: 'moved' }>

export function readChatSendResult(answer: unknown): ChatSendResult {
  const { data } = sendResultSchema.safeParse(answer)
  if (data?.kind !== 'done') {
    return data ?? { kind: 'unknown' }
  }
  const told = isRecord(answer) ? answer.chats : undefined
  const isWhole =
    told === undefined ||
    (Array.isArray(told) && told.length < MOST_FOUND && told.length === data.chats?.length)
  return isWhole ? data : { ...data, isCut: true }
}

/** `id`: at most 40 plain characters. */
export type ChatButton = { id: string; label: string; style?: 'good' | 'bad' }
/** The whole post as it is to be; in some apps a change without its buttons takes them away. */
export type ChatChange = { text: string; buttons: ChatButton[] }

export type ChatOutgoing = {
  /** A UUID, the same when Orca tries again. */
  id: string
  chat: string
  thread?: string
  replyTo?: string
  text: string
  tags?: ChatTag[]
  files?: { name: string; path: string }[]
  buttons?: ChatButton[]
  /** Changed and taken away later; posted without a sound. */
  working?: true
}

/** Points at one post. */
export type ChatMessageAt = z.infer<typeof messageAtSchema>

export type ChatLogin = Record<string, string>

/** What Orca has of an account from before, so that the plugin can pass on what came since. */
const seenSchema = lazyZodSchema(() =>
  z.object({
    since: z.number().optional(),
    chats: z.record(z.string(), z.object({ message: z.string(), sentAt: z.number().optional() }))
  })
)
export type ChatSeen = z.infer<typeof seenSchema>

export const chatConnectParamsSchema = lazyZodSchema(() =>
  z.object({
    connection: connectionId(),
    app: z.string(),
    account: z.string(),
    login: z.record(z.string(), z.string()),
    seen: seenSchema.optional()
  })
)
export const chatSendParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), post: z.unknown() })
)
/** For each of `CHAT_OPTIONAL_CALLS`; the plugin gets `args` as they are. */
export const chatOptionalCallParamsSchema = lazyZodSchema(() =>
  z.object({ connection: connectionId(), args: z.array(z.unknown()) })
)
export const chatCloseParamsSchema = lazyZodSchema(() => z.object({ connection: connectionId() }))

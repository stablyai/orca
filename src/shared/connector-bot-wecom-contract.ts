// WeCom 智能机器人 long connection (WebSocket): frames, limits, addresses and RPC results.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const BOT_WECOM_OFF = 'wecom_off'
export const WECOM_DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com'
/** WeCom Bot IDs are opaque, so only the shape is bounded: a pasted line is never a whole file. */
export const WECOM_BOT_ID_PATTERN = /^[\w-]{1,128}$/

export const WECOM_CONNECT_ERRORS = {
  botNotFound: 'bot_not_found',
  alreadyLinked: 'wecom_bot_already_linked',
  invalidCredentials: 'invalid_credentials',
  unreachable: 'unreachable'
} as const

/**
 * WeCom's time limits, in one place. The 5-second reply, 6-minute stream and 24-hour async
 * windows come from the WeCom SDK and its setup guide; confirm them against WeCom document
 * 101463 before changing behaviour that depends on them.
 */
export const WECOM_LIMITS = {
  handshakeTimeoutMs: 15_000,
  pingIntervalMs: 30_000,
  /** Unanswered pings before the socket is treated as dead. */
  maxMissedPongs: 2,
  replyAckTimeoutMs: 10_000,
  /** WeCom closes a callback with no reply after this long. */
  firstReplyMs: 5_000,
  /** A stream may last this long from its first frame. */
  streamMaxMs: 6 * 60_000,
  /** The connector ends a stream this early, leaving room before `streamMaxMs`. */
  streamStopMs: 5 * 60_000,
  /** How long after a message a proactive message may still reach its chat. */
  asyncWindowMs: 24 * 60 * 60_000,
  streamContentMaxBytes: 20_480,
  /** Full-replacement stream frames are at least this far apart. */
  streamUpdateMinMs: 1_000,
  reconnectBaseMs: 1_000,
  reconnectMaxMs: 60_000,
  failedRestartMs: 120_000
} as const

/** The same limits as plain numbers, for options that override some of them. */
export type WeComNumberLimits = { [K in keyof typeof WECOM_LIMITS]: number }

/** WeCom folds content inside one `<think>` block into a thinking process (document 62157). */
export const WECOM_THINK_OPEN = '<think>'
export const WECOM_THINK_CLOSE = '</think>'

export const WECOM_TEXT = {
  /** The first frame, sent at once so WeCom keeps the callback open and shows its folded thinking state. */
  holding: `${WECOM_THINK_OPEN}${WECOM_THINK_CLOSE}`,
  /** Replaces the holding line while the agent works. */
  working: 'Working…',
  /** Ends a stream that ran out of time; the answer follows as a new message. */
  closing: 'Still working. The answer follows in a new message.',
  /** The turn did not start. */
  notStarted: 'That request could not be started. Please try again.',
  /** A callback kind this connector cannot read yet. */
  unsupported: 'I cannot read that kind of message here yet. Please send text.',
  /** An attachment could not be downloaded or decrypted. */
  mediaFailed: 'I could not read the attachment. Please send it again.',
  /** The bot has no owner yet: the person Orca's card names pairs by sending `pair <code>`. */
  claimed: 'You are now the owner of this bot in Orca.'
} as const

export const WECOM_WS_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'failed'
] as const
export type WeComWsState = (typeof WECOM_WS_STATES)[number]
/** `replaced`: another connection took the bot over, as WeCom allows one. */
export type WeComWsFailureReason = 'auth_error' | 'replaced' | 'unreachable' | 'other'

export type WeComFrame<T = unknown> = {
  cmd?: string
  headers: { req_id: string }
  body?: T
  /** On a reply to one of our frames; 0 is success. */
  errcode?: number
  errmsg?: string
}

export type WeComPlace =
  | { chatType: 'single'; userId: string }
  | { chatType: 'group'; chatId: string }

/** A media download URL, its per-URL key and what it holds (document 101463). */
export type WeComInboundMedia = {
  url: string
  aeskey: string
  kind: 'image' | 'file' | 'video'
}

const MEDIA_KINDS: Record<string, WeComInboundMedia['kind']> = {
  image: 'image',
  file: 'file',
  video: 'video'
}

export type WeComInboundMessage = {
  msgId: string
  /** Quoted by every reply to this message. */
  reqId: string
  place: WeComPlace
  senderId: string
  msgType: string
  /** The words of a text, voice or mixed message; null when it carries only media. */
  text: string | null
  /** Encrypted media in the message or its quote. */
  media: WeComInboundMedia[]
  /** Words quoted by this message, when WeCom gave any. */
  quoteText: string | null
  unsupported: boolean
  /** From WeCom's own assistant or a channel rather than a person. */
  fromService: boolean
}

/** At most the attachments one turn can take. */
export const WECOM_MAX_INBOUND_MEDIA = 4

export const WECOM_MSG_COMMAND = 'aibot_respond_msg'
export const WECOM_SEND_COMMAND = 'aibot_send_msg'
const CALLBACK_COMMAND = 'aibot_msg_callback'
const EVENT_COMMAND = 'aibot_event_callback'

const asRecord = (value: unknown): Record<string, unknown> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an object is read only through string keys, always with undefined-safe lookups.
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const asText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Text a callback or a quoted message carries: its words, a transcript, or a mixed message's parts. */
function wecomReadableText(body: Record<string, unknown>): string | undefined {
  const direct = asText(asRecord(body.text).content) ?? asText(asRecord(body.voice).content)
  if (direct) {
    return direct
  }
  if (body.msgtype !== 'mixed') {
    return undefined
  }
  const parts = asArray(asRecord(body.mixed).msg_item).flatMap((item) => {
    const part = asRecord(item)
    return part.msgtype === 'text' ? [asText(asRecord(part.text).content) ?? ''] : []
  })
  const joined = parts.join('\n').trim()
  return joined || undefined
}

/** Encrypted media in a callback or a quote, each with its own decryption key. */
function wecomReadableMedia(body: Record<string, unknown>): WeComInboundMedia[] {
  const found: WeComInboundMedia[] = []
  const add = (candidate: unknown, kind: WeComInboundMedia['kind']): void => {
    const part = asRecord(candidate)
    const url = asText(part.url)
    const aeskey = asText(part.aeskey)
    if (url && aeskey) {
      found.push({ url, aeskey, kind })
    }
  }
  const msgType = asText(body.msgtype) ?? ''
  const own = MEDIA_KINDS[msgType]
  if (own) {
    add(body[msgType], own)
  }
  if (msgType === 'mixed') {
    for (const item of asArray(asRecord(body.mixed).msg_item)) {
      const part = asRecord(item)
      const itemType = asText(part.msgtype) ?? ''
      const kind = MEDIA_KINDS[itemType]
      if (kind) {
        add(part[itemType], kind)
      }
    }
  }
  return found.slice(0, WECOM_MAX_INBOUND_MEDIA)
}

export function encodeWecomFrame(cmd: string, reqId: string, body?: unknown): string {
  return JSON.stringify({
    cmd,
    headers: { req_id: reqId },
    ...(body === undefined ? {} : { body })
  })
}

/** One frame off the socket; null when it is not JSON or has no `req_id`. */
export function parseWecomFrame(raw: string): WeComFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only req_id is read here; the rest of the frame is decoded field by field.
  const frame = parsed as WeComFrame
  return asText(frame.headers?.req_id) ? frame : null
}

/** A reply to a frame of ours, which carries no `cmd`. */
export function isWecomAck(frame: WeComFrame): frame is WeComFrame & { errcode: number } {
  return frame.cmd === undefined && typeof frame.errcode === 'number'
}

/** Another connection subscribed with the same Bot ID, so WeCom is about to close this one. */
export function isWecomDisconnectedEvent(frame: WeComFrame): boolean {
  return (
    frame.cmd === EVENT_COMMAND &&
    asRecord(asRecord(frame.body).event).eventtype === 'disconnected_event'
  )
}

export function decodeWecomCallback(frame: WeComFrame): WeComInboundMessage | null {
  if (frame.cmd !== CALLBACK_COMMAND) {
    return null
  }
  const body = asRecord(frame.body)
  const msgId = asText(body.msgid)
  if (!msgId) {
    return null
  }
  const chatType = body.chattype === 'group' ? 'group' : 'single'
  const senderId = asText(asRecord(body.from).userid) ?? ''
  const msgType = asText(body.msgtype) ?? ''
  const quote = asRecord(body.quote)
  const content = wecomReadableText(body)
  const quoteText = wecomReadableText(quote) ?? null
  const media = [...wecomReadableMedia(body), ...wecomReadableMedia(quote)].slice(
    0,
    WECOM_MAX_INBOUND_MEDIA
  )
  return {
    msgId,
    reqId: frame.headers.req_id,
    place:
      chatType === 'group'
        ? { chatType: 'group', chatId: asText(body.chatid) ?? '' }
        : { chatType: 'single', userId: senderId },
    senderId,
    msgType,
    text: content ?? null,
    media,
    quoteText,
    unsupported: content === undefined && media.length === 0,
    fromService: body.compat_info !== undefined
  }
}

const EXTERNAL_ID_PREFIX = 'wecom'

export function wecomConversationExternalId(wecomBotId: string, place: WeComPlace): string {
  return place.chatType === 'group'
    ? `${EXTERNAL_ID_PREFIX}:${wecomBotId}:g:${place.chatId}`
    : `${EXTERNAL_ID_PREFIX}:${wecomBotId}:u:${place.userId}`
}

export function parseWecomConversationExternalId(
  externalId: string
): { wecomBotId: string; place: WeComPlace } | null {
  const parts = externalId.split(':')
  if (
    parts.length < 4 ||
    parts[0] !== EXTERNAL_ID_PREFIX ||
    !WECOM_BOT_ID_PATTERN.test(parts[1]!)
  ) {
    return null
  }
  const id = parts.slice(3).join(':')
  const place: WeComPlace | null =
    !id || parts[2] === undefined
      ? null
      : parts[2] === 'g'
        ? { chatType: 'group', chatId: id }
        : parts[2] === 'u'
          ? { chatType: 'single', userId: id }
          : null
  return place ? { wecomBotId: parts[1]!, place } : null
}

/** The reply outbox's account for everything said in one WeCom bot's chats. */
export const wecomReplyAccount = (wecomBotId: string): string => `wecom:${wecomBotId}`
export const wecomDeliveryId = (msgId: string): string => `wc:${msgId}`

const encoder = new TextEncoder()
export const utf8Bytes = (text: string): number => encoder.encode(text).length

/** `text` in pieces of at most `maxBytes`; a piece keeps its line breaks where it can. */
export function splitWecomText(text: string, maxBytes: number): string[] {
  const pieces: string[] = []
  let rest = text
  while (utf8Bytes(rest) > maxBytes) {
    let cut = 0
    let bytes = 0
    // Count whole code points so a piece never ends inside a character.
    for (const char of rest) {
      const size = utf8Bytes(char)
      if (bytes + size > maxBytes) {
        break
      }
      bytes += size
      cut += char.length
    }
    const lineBreak = rest.lastIndexOf('\n', cut - 1)
    if (lineBreak > cut / 2) {
      cut = lineBreak + 1
    }
    pieces.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) {
    pieces.push(rest)
  }
  return pieces.length > 0 ? pieces : ['']
}

export const BotWeComBotSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().regex(WECOM_BOT_ID_PATTERN),
    /** Claimed by the first person who messages the bot directly. */
    ownerWeComUserId: z.string().min(1).optional()
  })
)

export type ConnectorWeComBotStatus = {
  wecomBotId: string
  botId: string
  ownerWeComUserId?: string
  wsState: WeComWsState
  wsFailureReason?: WeComWsFailureReason
  wsFailureDetail?: string
  lastInboundMessageAt?: number
  /** While the bot has no owner: the code its owner sends it in a direct message. */
  pairingCode?: string
}

export type ConnectorWeComState = { bots: ConnectorWeComBotStatus[] }

export type ConnectorWeComConnectResult =
  | { status: 'connected'; bot: ConnectorWeComBotStatus; pairingCode?: string }
  | { status: 'auth_error'; error: string; detail?: string }
  | { status: 'unreachable'; error: string }

export type ConnectorWeComResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; detail?: string }

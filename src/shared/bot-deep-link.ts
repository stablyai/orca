import { ACCESS_REQUEST_TOKEN_PATTERN } from './connector-bot-access-contract'
import {
  parseConnectorLinkUrl,
  type ConnectorLinkDeepLink,
  type ConnectorLinkSource
} from './connectors/connector-return-link-url'
import { CONNECTOR_SOURCES, type ConnectorSource } from './connectors/external-conversation-link'

/** `orca://bot/<botId>?conversation=<source>:<externalId>`, the "Open in Orca" link on bot thread posts; bare `orca://bot/<botId>` opens the bot's Home. `&botItem=<n>` opens that item instead, and with `&itemUid=<uid>&host=<fingerprint>` only that item on that computer. */
export type BotDeepLink = {
  botId: string
  conversation?: { source: ConnectorSource; externalId: string }
  sessionId?: string
  /** A chat timeline item in `sessionId`. */
  itemId?: string
  /** A piece of the bot's tracked work, by its number on the owner's computer (`&botItem=<n>`). */
  botItem?: number
  pin?: BotItemPin
}

/** The one item a link opens, whatever has its number now, on the one computer it is on. */
export type BotItemPin = {
  itemUid: string
  /** That computer's `peerFingerprint`, the same on both sides of a pairing. It grants nothing. */
  host: string
}

export type PinnedBotItemLink = { botId: string; botItem: number; pin: BotItemPin }

export { parseConnectorLinkUrl, type ConnectorLinkDeepLink, type ConnectorLinkSource }

/** `orca://bot/access-request?t=<token>`, the owner's "Review in Orca" on a request for access to a bot. */
export type BotAccessRequestDeepLink = { token: string }

/** `orca://teams/connect?p=<sealed>`, "It's me" in Microsoft Teams: whom it was made for, which only the cloud reads. */
export type TeamsItsMeDeepLink = { pressed: string }

/** A pulled bot link: main focused its terminal, the renderer opens its chat, or it is gone. */
export type BotDeepLinkOutcome =
  | { kind: 'chat'; workspaceId: string; sessionId: string; itemId?: string }
  // `conversation`: this computer has no chat for the link's thread, so it may be another computer's bot.
  | { kind: 'home'; botId: string; conversation?: BotDeepLink['conversation'] }
  | { kind: 'missing' }
  | ({ kind: 'connector-link' } & ConnectorLinkDeepLink)
  | ({ kind: 'access-request' } & BotAccessRequestDeepLink)
  | ({ kind: 'teams-its-me' } & TeamsItsMeDeepLink)
  | { kind: 'bot-share'; shareId: string }
  | { kind: 'bot-item'; botId: string; botItem: number; pin?: BotItemPin }

const ACCESS_REQUEST_PATH = 'access-request'

const BOT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
// Matched exactly against stored links, never used as a path; bounded and printable only.
const EXTERNAL_ID_PATTERN = /^[\x21-\x7e]{1,512}$/
const BOT_ITEM_PATTERN = /^[1-9]\d{0,9}$/

// The whole link, so nothing else can ride along. A host reads an all-digit uid as an item number.
const PINNED_BOT_ITEM_LINK =
  /^orca:\/\/bot\/([A-Za-z0-9_-]{1,128})\?botItem=([1-9]\d{0,9})&itemUid=(?!\d+&)([A-Za-z0-9_-]{1,128})&host=([A-Za-z0-9_-]{43})$/

export function parsePinnedBotItemLink(value: string): PinnedBotItemLink | null {
  const [, botId, botItem, itemUid, host] = PINNED_BOT_ITEM_LINK.exec(value) ?? []
  return botId && itemUid && host && botId !== ACCESS_REQUEST_PATH
    ? { botId, botItem: Number(botItem), pin: { itemUid, host } }
    : null
}

/** Null when a part is missing or malformed: such a link would open nothing. */
export function formatPinnedBotItemLink(
  botId: string | undefined,
  botItem: number | undefined,
  pin: Partial<BotItemPin>
): string | null {
  if (!botId || !botItem || !pin.itemUid || !pin.host) {
    return null
  }
  const link = `orca://bot/${botId}?botItem=${botItem}&itemUid=${pin.itemUid}&host=${pin.host}`
  return parsePinnedBotItemLink(link) ? link : null
}

function isConnectorSource(value: string): value is ConnectorSource {
  return CONNECTOR_SOURCES.some((source) => source === value)
}

export function parseBotDeepLink(value: string): BotDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'orca:' || url.host !== 'bot') {
    return null
  }
  // Never read as unpinned: its number may be another item's here.
  if (url.searchParams.has('itemUid') || url.searchParams.has('host')) {
    return parsePinnedBotItemLink(url.href)
  }
  const botId = url.pathname.match(/^\/([^/]+)\/?$/)?.[1]
  if (!botId || !BOT_ID_PATTERN.test(botId) || botId === ACCESS_REQUEST_PATH) {
    return null
  }
  const botItemParam = url.searchParams.get('botItem')
  if (botItemParam !== null && !BOT_ITEM_PATTERN.test(botItemParam)) {
    return null
  }
  const botItem = botItemParam === null ? {} : { botItem: Number(botItemParam) }
  const conversation = url.searchParams.get('conversation')
  if (conversation === null) {
    return { botId, ...botItem }
  }
  const separator = conversation.indexOf(':')
  const source = conversation.slice(0, separator)
  const externalId = conversation.slice(separator + 1)
  if (separator === -1 || !isConnectorSource(source) || !EXTERNAL_ID_PATTERN.test(externalId)) {
    return null
  }
  const sessionId = url.searchParams.get('session')
  const itemId = url.searchParams.get('item')
  if (
    (sessionId !== null && !BOT_ID_PATTERN.test(sessionId)) ||
    (itemId !== null && (!sessionId || !EXTERNAL_ID_PATTERN.test(itemId) || itemId.length > 128))
  ) {
    return null
  }
  return {
    botId,
    conversation: { source, externalId },
    ...(sessionId ? { sessionId } : {}),
    ...(itemId ? { itemId } : {}),
    ...botItem
  }
}

/** Null for a pinned link that can't keep its pin: without it, the number may open another item. */
export function formatBotDeepLink({
  botId,
  conversation,
  sessionId,
  itemId,
  botItem,
  pin
}: BotDeepLink): string | null {
  if (pin) {
    return formatPinnedBotItemLink(botId, botItem, pin)
  }
  const url = new URL(`orca://bot/${botId}`)
  if (conversation) {
    url.searchParams.set('conversation', `${conversation.source}:${conversation.externalId}`)
    if (sessionId) {
      url.searchParams.set('session', sessionId)
      if (itemId) {
        url.searchParams.set('item', itemId)
      }
    }
  }
  if (botItem !== undefined) {
    url.searchParams.set('botItem', String(botItem))
  }
  return url.toString()
}

export function parseBotAccessRequestDeepLink(value: string): BotAccessRequestDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (
    url.protocol !== 'orca:' ||
    url.host !== 'bot' ||
    url.pathname !== `/${ACCESS_REQUEST_PATH}`
  ) {
    return null
  }
  const token = url.searchParams.get('t')
  return token !== null && ACCESS_REQUEST_TOKEN_PATTERN.test(token) ? { token } : null
}

export function formatBotAccessRequestDeepLink({ token }: BotAccessRequestDeepLink): string {
  return `orca://bot/${ACCESS_REQUEST_PATH}?t=${encodeURIComponent(token)}`
}

const TEAMS_PRESSED_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/

export function parseTeamsItsMeDeepLink(value: string): TeamsItsMeDeepLink | null {
  const url = URL.parse(value.trim())
  const pressed = url?.searchParams.get('p')
  return url?.protocol === 'orca:' &&
    url.host === 'teams' &&
    /^\/connect\/?$/.test(url.pathname) &&
    pressed &&
    TEAMS_PRESSED_PATTERN.test(pressed)
    ? { pressed }
    : null
}

export function formatTeamsItsMeDeepLink({ pressed }: TeamsItsMeDeepLink): string {
  return `orca://teams/connect?p=${pressed}`
}

import { ACCESS_REQUEST_TOKEN_PATTERN } from './connector-bot-access-contract'
import {
  CONNECTOR_CONNECT_SOURCES,
  type ConnectorConnectSource
} from './connectors/connector-cloud-contract'
import { CONNECTOR_SOURCES, type ConnectorSource } from './connectors/external-conversation-link'

/** `orca://bot/<botId>?conversation=<source>:<externalId>`, the "Open in Orca" link on bot thread posts; `orca://bot/<botId>?session=<sessionId>` opens a specific native bot chat; bare `orca://bot/<botId>` opens the bot's Home. */
export type BotDeepLink = {
  botId: string
  conversation?: { source: ConnectorSource; externalId: string }
  sessionId?: string
  itemId?: string
}

export type ConnectorLinkSource = ConnectorConnectSource

/**
 * `orca://<source>/link?t=<result>` from a connect trip's "Open Orca", when this computer had no
 * loopback port: the trip's one-time result, redeemed as is.
 */
export type ConnectorLinkDeepLink = { source: ConnectorLinkSource; token: string }

// Bounded as the host's redeem takes it; the code's own shape is the cloud contract's, checked where it's redeemed.
const CONNECTOR_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,512}$/

/** A connect trip's `orca://<source>/link?t=<result>`, its result unchecked against the cloud contract. */
export function parseConnectorLinkUrl(value: string): ConnectorLinkDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const source = CONNECTOR_CONNECT_SOURCES.find((known) => known === url.host)
  const token = url.searchParams.get('t')
  return url.protocol === 'orca:' &&
    source !== undefined &&
    /^\/link\/?$/.test(url.pathname) &&
    token !== null &&
    CONNECTOR_LINK_TOKEN_PATTERN.test(token)
    ? { source, token }
    : null
}

/** `orca://bot/access-request?t=<token>`, the owner's "Review in Orca" on a request for access to a bot. */
export type BotAccessRequestDeepLink = { token: string }

/** A pulled bot link: main focused its terminal, the renderer opens its chat, or it is gone. */
export type BotDeepLinkOutcome =
  | { kind: 'chat'; workspaceId: string; sessionId: string; itemId?: string }
  // `conversation`: this computer has no chat for the link's thread, so it may be another computer's bot.
  | { kind: 'home'; botId: string; conversation?: BotDeepLink['conversation'] }
  // A native bot chat deep link: resolved on the bot's owning host (local or paired) before opening.
  | { kind: 'bot-session'; botId: string; sessionId: string }
  | { kind: 'missing' }
  | ({ kind: 'connector-link' } & ConnectorLinkDeepLink)
  | ({ kind: 'access-request' } & BotAccessRequestDeepLink)
  | { kind: 'bot-share'; shareId: string }

const ACCESS_REQUEST_PATH = 'access-request'

const BOT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
// Matched exactly against stored links, never used as a path; bounded and printable only.
const EXTERNAL_ID_PATTERN = /^[\x21-\x7e]{1,512}$/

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
  const botId = url.pathname.match(/^\/([^/]+)\/?$/)?.[1]
  if (!botId || !BOT_ID_PATTERN.test(botId) || botId === ACCESS_REQUEST_PATH) {
    return null
  }
  const conversations = url.searchParams.getAll('conversation')
  const sessions = url.searchParams.getAll('session')
  const items = url.searchParams.getAll('item')
  if (conversations.length > 1 || sessions.length > 1 || items.length > 1) {
    return null
  }
  const conversation = conversations[0] ?? null
  const sessionId = sessions[0] ?? null
  const itemId = items[0] ?? null
  if (sessionId !== null && !BOT_ID_PATTERN.test(sessionId)) {
    return null
  }
  if (conversation === null) {
    if (itemId !== null) {
      return null
    }
    return sessionId ? { botId, sessionId } : { botId }
  }
  const separator = conversation.indexOf(':')
  const source = conversation.slice(0, separator)
  const externalId = conversation.slice(separator + 1)
  if (separator === -1 || !isConnectorSource(source) || !EXTERNAL_ID_PATTERN.test(externalId)) {
    return null
  }
  if (itemId !== null && (!sessionId || !EXTERNAL_ID_PATTERN.test(itemId) || itemId.length > 128)) {
    return null
  }
  return {
    botId,
    conversation: { source, externalId },
    ...(sessionId ? { sessionId } : {}),
    ...(itemId ? { itemId } : {})
  }
}

export function formatBotDeepLink({ botId, conversation, sessionId, itemId }: BotDeepLink): string {
  const url = new URL(`orca://bot/${botId}`)
  if (conversation) {
    url.searchParams.set('conversation', `${conversation.source}:${conversation.externalId}`)
  }
  if (sessionId) {
    url.searchParams.set('session', sessionId)
    if (conversation && itemId) {
      url.searchParams.set('item', itemId)
    }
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

// Contract between the host and the app for WeCom (企微) AI bots over the official long connection.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

/** Orca Cloud can switch the connector off for an account without a release. */
export const BOT_WECOM_OFF = 'wecom_off'
/** The bot already has as many WeCom bots as a record keeps. */
export const BOT_WECOM_LINK_LIMIT = 'wecom_link_limit'

/** The long connection an AI bot subscribes to; a private deployment overrides it per host. */
export const WECOM_WS_URL = 'wss://openws.work.weixin.qq.com'

/** BotID from the admin console's AI bot page (API mode, long connection). */
export const WECOM_BOT_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/
/** The long-connection Secret, which is a different credential from the callback Token/AESKey. */
export const WECOM_SECRET_PATTERN = /^[A-Za-z0-9+/=._-]{16,256}$/

export function isWeComBotId(value: string): boolean {
  return WECOM_BOT_ID_PATTERN.test(value.trim())
}

export function isWeComSecret(value: string): boolean {
  return WECOM_SECRET_PATTERN.test(value.trim())
}

/** Admin console page where BotID + Secret live: a first-run hint, never fetched. */
export const WECOM_ADMIN_CONSOLE_URL = 'https://work.weixin.qq.com/wework_admin/frame#/aiHelper'

export const WECOM_CONNECTION_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'failed',
  'taken_over'
] as const
export type WeComConnectionState = (typeof WECOM_CONNECTION_STATES)[number]

export const WeComConnectionStateSchema = lazyZodSchema(() => z.enum(WECOM_CONNECTION_STATES))

/**
 * Why a bot is not connected. `auth_error`: BotID/Secret refused (fix the credential);
 * `takeover`: another host subscribed the same BotID, so this host stopped competing.
 */
export const WECOM_FAILURE_REASONS = ['auth_error', 'network', 'takeover'] as const
export type WeComFailureReason = (typeof WECOM_FAILURE_REASONS)[number]

export const WeComFailureReasonSchema = lazyZodSchema(() => z.enum(WECOM_FAILURE_REASONS))

export type ConnectorWeComBotStatus = {
  /** The bot's BotID in WeCom's admin console. */
  wecomBotId: string
  /** The Orca bot this connection answers for. */
  botId: string
  botName?: string
  /** WeCom user id of the owner who paired: the only person who may ask until others are added. */
  ownerWecomUserId?: string
  ownerName?: string
  /** Shown until an owner pairs, so the first message can only ever be that code. */
  pairingCode?: string
  connectionState: WeComConnectionState
  failureReason?: WeComFailureReason
  lastInboundMessageAt?: number
}

export type ConnectorWeComState = {
  bots: ConnectorWeComBotStatus[]
}

export type ConnectorWeComResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** The reply account rows carry, so an outbox drain only sends this bot's own answers. */
export function weComReplyAccount(wecomBotId: string): string {
  return `wecom:${wecomBotId}`
}

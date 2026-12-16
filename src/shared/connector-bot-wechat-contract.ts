// The WeChat iLink bot's local contract: off codes, token shape, and what a connected bot reports.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const BOT_WECHAT_OFF = 'wechat_off'
/** The bot already has as many WeChat bots as a record keeps. */
export const BOT_WECHAT_LINK_LIMIT = 'wechat_link_limit'
export const BOT_WECHAT_TOKEN_REJECTED = 'wechat_token_rejected'

/** An iLink bot token: `<bot_user_id>@im.bot:<secret>` (the credential store's own shape check). */
export const WECHAT_BOT_TOKEN_PATTERN = /^[A-Za-z0-9_-]+@im\.bot:[0-9a-f]{16,}$/

/** The bot id extracted from a token (`extractWechatBotIdFromToken`): the `<bot_user_id>` half, no secret. */
export const WECHAT_BOT_ID_PATTERN = /^[A-Za-z0-9_-]+$/

export const WECHAT_POLL_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'auth_error',
  'failed'
] as const
export type WechatPollState = (typeof WECHAT_POLL_STATES)[number]

export const WechatPollStateSchema = lazyZodSchema(() => z.enum(WECHAT_POLL_STATES))

export function isValidWechatBotToken(token: string): boolean {
  return WECHAT_BOT_TOKEN_PATTERN.test(token.trim())
}

/** The bot user id from `<id>@im.bot:<secret>`: the token's own identity, no network call needed. */
export function extractWechatBotIdFromToken(token: string): string | null {
  const trimmed = token.trim()
  const at = trimmed.indexOf('@im.bot:')
  return at > 0 ? trimmed.slice(0, at) : null
}

export type ConnectorWechatBotStatus = {
  wechatBotId: string
  botId: string
  /** The owner's WeChat user id the bot answers, from the credential it was set up with. */
  ownerUserId: string
  ownerName?: string
  pollState: WechatPollState
  lastError?: string
}

/** The QR login session handed to the dialog: what to render and when it dies. */
export type ConnectorWechatQrStartResult = {
  sessionId: string
  /** The URL the dialog renders as a QR: `qrcode_img_content`, scanned by the owner's WeChat. */
  qrUrl: string
  expiresAt: number
  expiresInSec: number
}

/** One long-poll result. `verifyCode` is the phone WeChat's PIN for the need-verifycode states. */
export type ConnectorWechatQrPollResult =
  | { status: 'pending' }
  | { status: 'scaned' }
  | { status: 'need_verifycode' }
  | { status: 'connected'; wechatBotId: string; ownerUserId: string }
  | { status: 'expired' }
  | { status: 'error'; error: string }

export type ConnectorWechatState = {
  bots: ConnectorWechatBotStatus[]
}

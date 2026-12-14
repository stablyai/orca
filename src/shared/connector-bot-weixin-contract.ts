// Contract for the local personal-Weixin (iLink) connector: bind scan, poll states and owner status.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const BOT_WEIXIN_OFF = 'weixin_off'
export const BOT_WEIXIN_NOT_CONNECTED = 'weixin_not_connected'
/** Why a reply could not be posted: the conversation's context is gone, so it is never borrowed. */
export const WEIXIN_REPLY_CONTEXT_MISSING = 'reply_context_missing'
export const WEIXIN_REPLY_CONTEXT_STALE = 'reply_context_stale'

/** Long-poll states a Weixin account host reports; `session_paused` is the protocol's ret -14. */
export const WEIXIN_POLL_STATES = [
  'disconnected',
  'connecting',
  'connected',
  'reconnecting',
  'session_paused',
  'auth_error',
  'failed'
] as const
export type WeixinPollState = (typeof WEIXIN_POLL_STATES)[number]

export const WeixinPollStateSchema = lazyZodSchema(() => z.enum(WEIXIN_POLL_STATES))

/** Bind-scan progress shown in the setup dialog, from QR fetch to account confirmation. */
export const WEIXIN_LOGIN_STATES = [
  'idle',
  'waiting',
  'scanned',
  'need_verify_code',
  'refreshing',
  'confirmed',
  'expired',
  'cancelled',
  'failed'
] as const
export type WeixinLoginState = (typeof WEIXIN_LOGIN_STATES)[number]

export type ConnectorWeixinLoginStatus = {
  state: WeixinLoginState
  /** The bind QR's content to draw; never logged and never kept past the dialog. */
  qrContent?: string
  /** 1-based refresh count, so an expired QR that refreshed says so. */
  refreshCount?: number
  ilinkBotId?: string
  /** Why the scan stopped: `qr_untrusted_host`, `qr_fetch_failed`, `refresh_limit`, `cancelled`. */
  reason?: string
}

export type ConnectorWeixinAccountStatus = {
  ilinkBotId: string
  botId: string
  botName?: string
  /** The scanning account id from the confirm response: a hint, not an authorization. */
  scanUserId?: string
  ownerUserId?: string
  ownerName?: string
  /** A sender waiting for the local owner to confirm them; unconfirmed senders never wake the bot. */
  pendingOwnerUserId?: string
  pollState: WeixinPollState
  /** Epoch ms when Weixin's own pause ends; only while `pollState` is `session_paused`. */
  sessionPausedUntil?: number
  lastError?: string
}

export type ConnectorWeixinState = {
  accounts: ConnectorWeixinAccountStatus[]
}

export type ConnectorWeixinStartLoginResult = {
  status: 'waiting' | 'failed'
  qrContent?: string
  reason?: string
}

export type ConnectorWeixinLoginPollResult = {
  status: WeixinLoginState
  qrContent?: string
  refreshCount?: number
  reason?: string
  account?: ConnectorWeixinAccountStatus
}

export type ConnectorWeixinDiagnosticsResult = {
  json: string
}

export type ConnectorWeixinFinishLoginResult =
  | { status: 'connected'; account: ConnectorWeixinAccountStatus }
  | { status: 'failed'; reason: string }

export const WEIXIN_VERIFY_CODE_PATTERN = /^\d{4,8}$/

/** The digits WeChat asks for when the bind needs a PIN; local generation only asks, never sends. */
export function isValidWeixinVerifyCode(code: string): boolean {
  return WEIXIN_VERIFY_CODE_PATTERN.test(code.trim())
}

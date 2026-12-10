import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const BOT_TELEGRAM_OFF = 'telegram_off'

/** Telegram Bot API token format (`<numeric_bot_id>:<secret>`). */
export const TELEGRAM_BOT_TOKEN_PATTERN = /^(\d{5,15}):([A-Za-z0-9_-]{30,80})$/

/** Numeric Telegram user/bot ID. */
export const TELEGRAM_NUMERIC_ID_PATTERN = /^\d{1,20}$/

/** Telegram bot username rules: 5-32 Latin/digit/underscore chars ending in `bot`. */
export const TELEGRAM_BOT_USERNAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{1,28}[bB][oO][tT]$/

export const TELEGRAM_POLL_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'conflict',
  'auth_error',
  'failed'
] as const
export type TelegramPollState = (typeof TELEGRAM_POLL_STATES)[number]

export const TelegramPollStateSchema = lazyZodSchema(() => z.enum(TELEGRAM_POLL_STATES))

export function isValidTelegramBotToken(token: string): boolean {
  return TELEGRAM_BOT_TOKEN_PATTERN.test(token.trim())
}

export function extractTelegramBotIdFromToken(token: string): string | null {
  const match = TELEGRAM_BOT_TOKEN_PATTERN.exec(token.trim())
  return match ? match[1] : null
}

export function normalizeTelegramUsername(username: string): string {
  return username.trim().replace(/^@+/, '')
}

export type ConnectorTelegramBotStatus = {
  telegramBotId: string
  botId: string
  botUsername: string
  botName?: string
  ownerTelegramUserId?: string
  ownerName?: string
  ownerUsername?: string
  canReadAllGroupMessages?: boolean
  canJoinGroups?: boolean
  hasTopicsEnabled?: boolean
  webhookConflictUrl?: string
  pollState: TelegramPollState
  lastError?: string
}

export type ConnectorTelegramState = {
  bots: ConnectorTelegramBotStatus[]
}

/** Contract with `orca-cloud-connector` `POST /v1/telegram/pairings`. */
export type TelegramPairingStartRequest = {
  botName: string
}

export type TelegramPairingStartResponse = {
  pairingId: string
  suggestedUsername: string
  deepLink: string
  expiresAt: number
}

/** Contract with `orca-cloud-connector` `GET /v1/telegram/pairings/:id`. */
export type TelegramPairingPollResponse =
  | { status: 'pending'; expiresAt?: number }
  | {
      status: 'ready'
      token: string
      botUsername: string
      ownerUserId: string
      ownerName?: string
      ownerUsername?: string
    }
  | { status: 'expired' }

export type ConnectorTelegramPairingStartResult = {
  pairingId: string
  suggestedUsername: string
  deepLink: string
  expiresAt: number
}

export type ConnectorTelegramPairingPollResult =
  | { status: 'pending'; expiresAt: number }
  | { status: 'connected'; bot: ConnectorTelegramBotStatus }
  | { status: 'webhook_conflict'; webhookUrl: string }
  | { status: 'expired' }
  | { status: 'error'; error: string; message?: string }

export type ConnectorTelegramAllowlistUserInput = {
  userId: string
  name?: string
}

export type ConnectorTelegramFinishConnectInput = {
  botId: string
  token: string
  botUsername?: string
  ownerUserId: string
  ownerName?: string
  ownerUsername?: string
  allowedUsers?: readonly ConnectorTelegramAllowlistUserInput[]
  clearExistingWebhook?: boolean
}

export type ConnectorTelegramSendResult = {
  telegramBotId: string
  chatId: number
  messageId: number
}

export type ConnectorTelegramFinishConnectResult =
  | { status: 'connected'; bot: ConnectorTelegramBotStatus }
  | { status: 'webhook_conflict'; webhookUrl: string }
  | { status: 'auth_error'; error: string }

export type ConnectorTelegramCheckPrivacyResult =
  | {
      status: 'ok'
      canReadAllGroupMessages: boolean
      canJoinGroups: boolean
      hasTopicsEnabled: boolean
    }
  | { status: 'auth_error'; error: string }

export type ConnectorTelegramPerson = {
  userId: string
  name: string
  username?: string
}

export type ConnectorTelegramPeopleResult = {
  people: ConnectorTelegramPerson[]
}

export type ConnectorTelegramDiagnosticsResult = {
  json: string
}

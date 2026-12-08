import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FEISHU_CLI_MISSING = 'Feishu CLI is not installed on this host'
/** Stable host message so the dialog can explain a duplicate app without leaking SQL. */
export const FEISHU_APP_ALREADY_CONNECTED =
  'This Feishu app is already connected to another bot on this host'

/** The only app ID shape the host accepts for Feishu apps. No `g` flag: callers test repeatedly. */
export const FEISHU_APP_ID = /^cli_[0-9a-fA-F]{16}$/

const FEISHU_AUTHORIZATION_ORIGINS = new Set([
  'https://accounts.feishu.cn',
  'https://accounts.larksuite.com'
])
const FEISHU_LAUNCHER_ORIGINS = new Set(['https://open.feishu.cn', 'https://open.larksuite.com'])
const FEISHU_LAUNCHER_PATH = '/page/launcher'

/** Only the official device-authorization and launcher pages may be displayed or opened. */
export function isFeishuAuthorizationUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      (FEISHU_AUTHORIZATION_ORIGINS.has(url.origin) ||
        (FEISHU_LAUNCHER_ORIGINS.has(url.origin) && url.pathname === FEISHU_LAUNCHER_PATH))
    )
  } catch {
    return false
  }
}

export const FeishuOpenId = lazyZodSchema(() => z.string().regex(/^ou_[a-zA-Z0-9_-]{1,120}$/))
export const FeishuChatId = lazyZodSchema(() => z.string().regex(/^oc_[a-zA-Z0-9_-]{1,120}$/))
export const FeishuGroupPolicy = lazyZodSchema(() =>
  z.strictObject({
    chatIds: z
      .array(FeishuChatId)
      .min(1)
      .max(20)
      .transform((values) => [...new Set(values)]),
    senders: z
      .array(FeishuOpenId)
      .max(200)
      .default([])
      .transform((values) => [...new Set(values)])
  })
)
export type FeishuGroupPolicy = z.infer<typeof FeishuGroupPolicy>
export const FeishuDmAllowlist = lazyZodSchema(() =>
  z
    .array(FeishuOpenId)
    .max(200)
    .transform((values) => [...new Set(values)])
)
export type FeishuDmAllowlist = z.infer<typeof FeishuDmAllowlist>
export const FeishuRefusal = lazyZodSchema(() =>
  z.strictObject({
    kind: z.enum(['dm', 'group', 'group-sender']),
    id: z.string().min(1).max(128),
    at: z.number().int().nonnegative()
  })
)
export type FeishuRefusal = z.infer<typeof FeishuRefusal>

/** State exposed to the bot owner's setup dialog. CLI credentials stay on the bot's host. */
export type FeishuSetup =
  | { profile: string; dmAllowlist?: FeishuDmAllowlist }
  | {
      appId: string
      appSecret: string
      dmAllowlist?: FeishuDmAllowlist
      group?: FeishuGroupPolicy
    }
export type FeishuRules = {
  dmAllowlist: FeishuDmAllowlist
  group: FeishuGroupPolicy | null
}
export type FeishuQrErrorCode =
  | 'denied'
  | 'expired'
  | 'timeout'
  | 'tls'
  | 'lark'
  | 'save-failed'
  | 'already-connected'
  | 'cancelled'
  | 'unknown'
export type FeishuQrBeginResult =
  | { ok: true; sessionId: string; authUrl: string; expireIn: number }
  | { ok: false; error: FeishuQrErrorCode }
export type FeishuQrStatus =
  | { status: 'waiting' }
  | { status: 'connected' }
  | { status: 'error'; error: FeishuQrErrorCode; appId?: string }
export type FeishuQrRules = {
  dmAllowlist?: FeishuDmAllowlist
  group?: FeishuGroupPolicy
}
export type FeishuLocalStatus =
  | 'off'
  | 'credentials-required'
  | 'disconnect-failed'
  | 'upload-permission'
  | 'connecting'
  | 'awaiting-pair'
  | 'pairing'
  | 'verification-failed'
  | 'listening'
  | 'cli-missing'
  | 'permission'
  | 'subscription'
  | 'profile-changed'
  | 'retrying'
  | 'paused'
  | 'review'
  | 'expired'
export type FeishuLocalState = {
  method?: 'cli' | 'sdk'
  profile?: string
  status: FeishuLocalStatus
  /** A listener problem hidden behind `awaiting-pair` so the pairing buttons stay visible. */
  listenerStatus?: FeishuLocalStatus
  /** False when this host cannot seal credentials, so QR setup would create an unusable app. */
  qrAvailable?: boolean
  appId?: string
  dmAllowlist?: FeishuDmAllowlist
  group?: FeishuGroupPolicy
  lastRefused?: FeishuRefusal | null
  pairingText?: string
}

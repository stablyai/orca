import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

const LARK_REGIONS = ['feishu', 'lark'] as const
export type LarkRegion = (typeof LARK_REGIONS)[number]

export const LarkRegionSchema = lazyZodSchema(() => z.enum(LARK_REGIONS))

const LARK_GROUP_MSG_STATUSES = ['active', 'pending_admin', 'missing', 'unknown'] as const
export type LarkGroupMsgStatus = (typeof LARK_GROUP_MSG_STATUSES)[number]

export const LarkGroupMsgStatusSchema = lazyZodSchema(() => z.enum(LARK_GROUP_MSG_STATUSES))

export const BOT_LARK_OFF = 'lark_off'

export const LARK_CONNECT_ERRORS = {
  platformPolicy: 'platform_policy',
  botFeatureDisabled: 'bot_feature_disabled',
  network: 'network_error',
  /** Only for a company's own server. */
  certificate: 'certificate_error',
  apiRefused: 'api_refused',
  /** The host's own endpoint env override is malformed; `detail` names it without its value. */
  invalidEndpointSetting: 'invalid_endpoint_setting'
} as const

/** The SDK's own App ID check: its WebSocket client silently never starts for any other shape. */
export const LARK_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/

/**
 * Orca's id of an app, called `appId` all over Orca: its App ID, and the address after it on a company's
 * own server. One App ID on two servers is two apps, with separate logins, access lists and chats.
 */
export const larkAppKey = (appId: string, serverAddress?: string): string =>
  // Chat ids are `<app>:<chat>`, so a port can't keep its colon.
  serverAddress ? `${appId}@${serverAddress.replaceAll(':', '~')}` : appId

/** The App ID that Feishu/Lark knows, and the `host[:port]` of its own server if it is on one. */
export function larkAppOfKey(key: string): { appId: string; serverAddress?: string } {
  const at = key.indexOf('@')
  return at === -1
    ? { appId: key }
    : { appId: key.slice(0, at), serverAddress: key.slice(at + 1).replaceAll('~', ':') }
}

type LarkEndpoints = {
  region: LarkRegion
  openApiBaseUrl: string
  accountsBaseUrl: string
  consoleUrl: string
  adminConsoleUrl: string
}

const REGION_ENDPOINTS: Record<LarkRegion, LarkEndpoints> = {
  feishu: {
    region: 'feishu',
    openApiBaseUrl: 'https://open.feishu.cn',
    accountsBaseUrl: 'https://accounts.feishu.cn',
    consoleUrl: 'https://open.feishu.cn/app',
    adminConsoleUrl: 'https://feishu.cn/admin'
  },
  lark: {
    region: 'lark',
    openApiBaseUrl: 'https://open.larksuite.com',
    accountsBaseUrl: 'https://accounts.larksuite.com',
    consoleUrl: 'https://open.larksuite.com/app',
    adminConsoleUrl: 'https://www.larksuite.com/admin'
  }
}

export function larkEndpoints(region: LarkRegion): LarkEndpoints {
  return REGION_ENDPOINTS[region]
}

const LARK_GROUP_MSG_SCOPE = 'im:message.group_msg' as const

const LARK_BASE_TENANT_SCOPES = [
  'im:message:send_as_bot',
  'im:message:update',
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  // The same mentions when another bot writes them.
  'im:message.group_at_msg.include_bot:readonly',
  'im:message:readonly',
  'im:message.reactions:write_only',
  'im:resource',
  'im:chat:read',
  'im:chat.members:read',
  'im:chat.members:bot_access'
] as const

export const LARK_SETUP_TENANT_SCOPES = [...LARK_BASE_TENANT_SCOPES, LARK_GROUP_MSG_SCOPE] as const

/** Optional, and never asked for in setup: a company admin may have to approve them. */
export const LARK_FIND_COLLEAGUES_SCOPES = [
  'directory:employee:search',
  'directory:employee.base.name.name:read'
] as const

export const LARK_TENANT_EVENTS = [
  'im.message.receive_v1',
  'im.chat.member.bot.added_v1',
  'im.chat.member.bot.deleted_v1'
] as const

export const LARK_CALLBACKS = ['card.action.trigger'] as const

/** JSON payload for batch-importing permissions during manual Developer Console setup. */
export function larkPermissionsImportJson(): string {
  return JSON.stringify(
    {
      scopes: {
        tenant: [...LARK_SETUP_TENANT_SCOPES],
        user: []
      }
    },
    null,
    2
  )
}

export type ConnectorLarkResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; detail?: string }

export type LarkWsFailureReason = 'auth_error' | 'config_error' | 'other'

export type ConnectorLarkAppStatus = {
  appId: string
  region: LarkRegion
  botId: string
  botName?: string
  botOpenId?: string
  tenantName?: string
  ownerOpenId?: string
  ownerName?: string
  groupMsgStatus?: LarkGroupMsgStatus
  appEnabled?: boolean
  canSendReplies?: boolean
  overQuota?: boolean
  wsState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed'
  wsFailureReason?: LarkWsFailureReason
  wsFailureDetail?: string
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type ConnectorLarkState = {
  apps: ConnectorLarkAppStatus[]
}

export type ConnectorLarkQrStartResult = {
  sessionId: string
  verificationUriComplete: string
  intervalSec: number
  expiresAt: number
  expiresInSec?: number
  region: LarkRegion
}

export type ConnectorLarkQrPollResult =
  | { status: 'pending'; region: LarkRegion; nextIntervalSec: number }
  | { status: 'domain_switched'; region: LarkRegion; nextIntervalSec: number }
  | { status: 'connected' | 'pending_admin' | 'pending_enable'; app: ConnectorLarkAppStatus }
  | { status: 'expired' }
  | { status: 'denied'; message?: string }
  | { status: 'error'; error: string; message?: string }

export type ConnectorLarkManualConnectResult =
  | { status: 'connected' | 'pending_admin' | 'pending_enable'; app: ConnectorLarkAppStatus }
  | { status: 'pairing_needed'; app: ConnectorLarkAppStatus; pairingCode: string }
  | { status: 'auth_error'; error: string }

export type ConnectorLarkCheckApprovalResult = {
  status: 'connected' | 'pending_admin' | 'pending_enable' | 'auth_error'
  groupMsgStatus: LarkGroupMsgStatus
  appEnabled?: boolean
  canSendReplies?: boolean
}

/** `app`: another app's bot in one of the chats, not a person. */
export type ConnectorLarkPerson = { openId: string; name: string; app?: true }
/** `nameShared`: another of the bot's groups has the same name, so the name alone doesn't say which. */
export type ConnectorLarkGroup = { chatId: string; name: string; nameShared?: true }
export type ConnectorLarkPeopleResult = {
  people: ConnectorLarkPerson[]
  groups?: ConnectorLarkGroup[]
  complete?: boolean
  /** Whether a typed name searches the company; absent when Feishu/Lark didn't say, or an older host. */
  findsColleagues?: boolean
  /** The company search didn't answer: only people the bot knows are here. */
  searchFailed?: true
}
/** Whether the app may hear other apps in groups; absent when Feishu/Lark didn't say. */
export type ConnectorLarkHearsAppsResult = { hearsApps?: boolean }
export type ConnectorLarkDiagnosticsResult = { json: string }

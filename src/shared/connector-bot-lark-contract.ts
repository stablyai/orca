import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const LARK_REGIONS = ['feishu', 'lark'] as const
export type LarkRegion = (typeof LARK_REGIONS)[number]

export const LarkRegionSchema = lazyZodSchema(() => z.enum(LARK_REGIONS))

export const LARK_GROUP_MSG_STATUSES = [
  'active',
  'pending_admin',
  'missing',
  'unknown',
  'not_requested'
] as const
export type LarkGroupMsgStatus = (typeof LARK_GROUP_MSG_STATUSES)[number]

export const LarkGroupMsgStatusSchema = lazyZodSchema(() => z.enum(LARK_GROUP_MSG_STATUSES))

/**
 * How much group traffic the app may read: `mention_only` asks for no group-read scope,
 * `all_group_messages` adds `im:message.group_msg` (may need an org admin's approval).
 */
export const LARK_GROUP_MODES = ['mention_only', 'all_group_messages'] as const
export type LarkGroupMode = (typeof LARK_GROUP_MODES)[number]

export const LarkGroupModeSchema = lazyZodSchema(() => z.enum(LARK_GROUP_MODES))

/** Apps saved before the mode pick existed already asked for group read. */
export const LARK_LEGACY_GROUP_MODE: LarkGroupMode = 'all_group_messages'

/** New setup starts mention-only: it needs no admin approval to work. */
export const LARK_SETUP_DEFAULT_GROUP_MODE: LarkGroupMode = 'mention_only'

export function larkGroupMode(mode: LarkGroupMode | undefined): LarkGroupMode {
  return mode ?? LARK_LEGACY_GROUP_MODE
}

export const BOT_LARK_OFF = 'lark_off'

/** The SDK's own App ID check: its WebSocket client silently never starts for any other shape. */
export const LARK_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/

export type LarkEndpoints = {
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

export const LARK_GROUP_MSG_SCOPE = 'im:message.group_msg' as const

export const LARK_BASE_TENANT_SCOPES = [
  'im:message:send_as_bot',
  'im:message:update',
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  'im:message:readonly',
  'im:message.reactions:write_only',
  'im:resource',
  'im:chat:read',
  'im:chat.members:read',
  'im:chat.members:bot_access'
] as const

export const LARK_GROUP_READ_TENANT_SCOPES = [
  ...LARK_BASE_TENANT_SCOPES,
  LARK_GROUP_MSG_SCOPE
] as const

/** Mention-only never asks for the group-read scope, so no approval link is ever needed. */
export function larkTenantScopes(mode: LarkGroupMode | undefined): readonly string[] {
  return larkGroupMode(mode) === 'mention_only'
    ? LARK_BASE_TENANT_SCOPES
    : LARK_GROUP_READ_TENANT_SCOPES
}

export const LARK_TENANT_EVENTS = [
  'im.message.receive_v1',
  'im.chat.member.bot.added_v1',
  'im.chat.member.bot.deleted_v1'
] as const

export const LARK_CALLBACKS = ['card.action.trigger'] as const

/** JSON payload for batch-importing permissions during manual Developer Console setup. */
export function larkPermissionsImportJson(
  mode: LarkGroupMode | undefined = LARK_LEGACY_GROUP_MODE
): string {
  return JSON.stringify(
    {
      scopes: {
        tenant: [...larkTenantScopes(mode)],
        user: []
      }
    },
    null,
    2
  )
}

export type ConnectorLarkResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type LarkWsFailureReason = 'auth_error' | 'other'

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
  groupMode?: LarkGroupMode
  /** The app version itself is not published/enabled yet, in any mode. */
  appEnabled?: boolean
  wsState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed'
  wsFailureReason?: LarkWsFailureReason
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
  /** The mode this registration actually requests; older hosts omit it. */
  groupMode?: LarkGroupMode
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
}

export type ConnectorLarkPerson = { openId: string; name: string }
export type ConnectorLarkPeopleResult = { people: ConnectorLarkPerson[] }
export type ConnectorLarkDiagnosticsResult = { json: string }

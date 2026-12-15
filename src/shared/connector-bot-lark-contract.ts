import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const LARK_REGIONS = ['feishu', 'lark'] as const
export type LarkRegion = (typeof LARK_REGIONS)[number]

export const LarkRegionSchema = lazyZodSchema(() => z.enum(LARK_REGIONS))

export const LARK_GROUP_MSG_STATUSES = ['active', 'pending_admin', 'missing', 'unknown'] as const
export type LarkGroupMsgStatus = (typeof LARK_GROUP_MSG_STATUSES)[number]

export const LarkGroupMsgStatusSchema = lazyZodSchema(() => z.enum(LARK_GROUP_MSG_STATUSES))

export const BOT_LARK_OFF = 'lark_off'

/** Why a proactive post to the owner's DM sent nothing; the words live in the CLI. */
export const LARK_OWNER_DM_REFUSALS = [
  'connector_off',
  'connector_start_failed',
  'bot_not_found',
  'no_feishu_app',
  'app_not_found',
  'app_ambiguous',
  'preferred_app_unavailable',
  'empty_text',
  'not_paired',
  'not_owner',
  'not_owner_dm',
  'send_failed'
] as const
export type LarkOwnerDmPostRefusal = (typeof LARK_OWNER_DM_REFUSALS)[number]

/** Where a proactive post to the bot's paired owner went, or why it refused. */
export type LarkOwnerDmPostResult =
  | { ok: true; appId: string; chatId?: string }
  | {
      ok: false
      refusal: LarkOwnerDmPostRefusal
      /** The apps the bot still has, for a refusal that is about naming one of them. */
      appIds?: string[]
      /** The preferred app that went missing; a refusal about it names this, never the bound list. */
      staleAppId?: string
      error?: string
    }

/** A refusal in words: what was true, and what to do instead. */
export function larkOwnerDmRefusalLine(
  result: Extract<LarkOwnerDmPostResult, { ok: false }>,
  named = 'that destination'
): string {
  const apps = result.appIds?.length ? ` (${result.appIds.join(', ')})` : ''
  switch (result.refusal) {
    case 'connector_off':
      return 'Feishu / Lark is off on this computer, so nothing was posted.'
    case 'connector_start_failed':
      return `Feishu / Lark couldn't start on this computer${
        result.error === 'credentials_unreadable'
          ? ' (the saved credentials are unreadable)'
          : result.error
            ? ` (${result.error})`
            : ''
      }, so nothing was posted.`
    case 'bot_not_found':
      return "This chat's bot is gone, so nothing was posted to Feishu."
    case 'no_feishu_app':
      return "This bot isn't connected to Feishu / Lark, so nothing was posted. Connect an app to it in Orca first."
    case 'app_not_found':
      return `This bot has no Feishu / Lark app${apps} by that id; nothing was posted.`
    case 'app_ambiguous':
      return `This bot has more than one Feishu / Lark app${apps}, and none is its preferred one; choose a preferred app for this bot in Orca's Feishu / Lark settings (or name one with --app), and nothing was posted.`
    case 'preferred_app_unavailable': {
      // The bound apps are still connected: only the app that went missing may be named here.
      const stale = result.staleAppId ? ` (${result.staleAppId})` : ''
      return `This bot's preferred Feishu / Lark app${stale} is no longer connected, so nothing was posted. Choose a preferred app for this bot in Orca's Feishu / Lark settings.`
    }
    case 'empty_text':
      return 'The text is empty, so nothing was posted.'
    case 'not_paired':
      return "This bot has no paired owner yet, so nothing was posted to Feishu. Message the app from the owner's Feishu account and send the pairing code Orca shows."
    case 'not_owner':
      return `Only this bot's paired owner gets a proactive message: ${named} isn't them, so nothing was posted.`
    case 'not_owner_dm':
      return "That DM is no longer proven to be the paired owner's, so nothing was posted. Re-pair the app in Orca and try again."
    case 'send_failed':
      // No "nothing was posted": a long answer posts its summary card before the file step fails.
      return `Feishu didn't accept the message${result.error ? `: ${result.error}` : '.'}`
  }
}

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

export const LARK_SETUP_TENANT_SCOPES = [...LARK_BASE_TENANT_SCOPES, LARK_GROUP_MSG_SCOPE] as const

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

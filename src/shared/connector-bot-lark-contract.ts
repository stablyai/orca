import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const LARK_REGIONS = ['feishu', 'lark'] as const
export type LarkRegion = (typeof LARK_REGIONS)[number]

export const LarkRegionSchema = lazyZodSchema(() => z.enum(LARK_REGIONS))

export const LARK_GROUP_MSG_STATUSES = ['active', 'pending_admin', 'missing', 'unknown'] as const
export type LarkGroupMsgStatus = (typeof LARK_GROUP_MSG_STATUSES)[number]

export const LarkGroupMsgStatusSchema = lazyZodSchema(() => z.enum(LARK_GROUP_MSG_STATUSES))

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

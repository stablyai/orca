export const BOT_WECOM_OFF = 'wecom_off'
export const BOT_WECOM_LINK_LIMIT = 'wecom_link_limit'
export const BOT_WECOM_BOT_ID_IN_USE = 'wecom_bot_id_in_use'
export const BOT_WECOM_CONNECT_FAILED = 'wecom_connect_failed'
export const BOT_WECOM_CREDENTIALS_REJECTED = 'wecom_credentials_rejected'
export const BOT_WECOM_NOT_CONNECTED = 'wecom_not_connected'
export const BOT_WECOM_PAUSED_BY_PEER = 'wecom_paused_by_peer'

/** 管理后台「智能机器人 → API 模式 → 长连接」地址，供 UI 引导链接使用。 */
export const WECOM_AIBOT_CONSOLE_URL = 'https://work.weixin.qq.com/wework_admin/frame#aiBot'
export const WECOM_DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com'
export const BOT_WECOM_INSECURE_WS_URL = 'wecom_insecure_ws_url'
export const WECOM_MAX_CONTENT_BYTES = 20_480

/** wss: for every host; plaintext ws: is allowed only on explicit loopback testing endpoints. */
export function isAllowedWeComWsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.username || url.password) {
      return false
    }
    if (url.protocol === 'wss:') {
      return true
    }
    return (
      url.protocol === 'ws:' &&
      (url.hostname === 'localhost' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === '::1' ||
        url.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

export const WECOM_CONNECTION_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'paused',
  'auth_error'
] as const
export type WeComConnectionState = (typeof WECOM_CONNECTION_STATES)[number]

export type ConnectorWeComBotStatus = {
  /** WeCom 智能机器人 BotID（全局唯一）。 */
  wecomBotId: string
  /** 绑定的 Orca Bot id。 */
  botId: string
  botName?: string
  ownerWeComUserId?: string
  ownerName?: string
  connectionState: WeComConnectionState
  lastError?: string
  lastInboundMessageAt?: number
  pairingCode?: string
}

export type ConnectorWeComState = {
  bots: ConnectorWeComBotStatus[]
}

export type ConnectorWeComClaimResult =
  | { status: 'pending'; bot: ConnectorWeComBotStatus; code: string }
  | { status: 'claimed'; bot: ConnectorWeComBotStatus }

export type ConnectorWeComConnectResult =
  | { status: 'connected'; bot: ConnectorWeComBotStatus }
  | { status: 'pending_claim'; bot: ConnectorWeComBotStatus; code: string }
  | { status: 'auth_error'; error: string }

export type ConnectorWeComPerson = { userId: string; name: string }
export type ConnectorWeComGroup = { chatId: string; name: string }
export type ConnectorWeComPeopleResult = {
  people: ConnectorWeComPerson[]
  groups?: ConnectorWeComGroup[]
}

export type ConnectorWeComDiagnosticsResult = { json: string }
export type ConnectorWeComResult<T> = { ok: true; value: T } | { ok: false; error: string }

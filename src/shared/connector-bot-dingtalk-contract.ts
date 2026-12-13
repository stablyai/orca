// Contract for the local DingTalk connector: endpoints, ids, and the host RPC result shapes.
export const BOT_DINGTALK_OFF = 'dingtalk_off'

export const DINGTALK_API_BASE_URL = 'https://api.dingtalk.com'
export const DINGTALK_OAPI_BASE_URL = 'https://oapi.dingtalk.com'
export const DINGTALK_DEVELOPER_CONSOLE_URL = 'https://open-dev.dingtalk.com/fe/app'

/** DingTalk AppKeys are `ding…`, but older and unified ids vary, so only the character set is checked. */
export const DINGTALK_CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/

/** The public AI card template the official connectors use across apps. */
export const DINGTALK_DEFAULT_CARD_TEMPLATE_ID = '02fcf2f4-5e02-4a85-b672-46d1f715543e.schema'

export type ConnectorDingTalkResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type DingTalkStreamFailureReason = 'auth_error' | 'other'

export type DingTalkStreamState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed'

export type ConnectorDingTalkAppStatus = {
  clientId: string
  botId: string
  robotName?: string
  ownerStaffId?: string
  ownerName?: string
  streamState: DingTalkStreamState
  streamFailureReason?: DingTalkStreamFailureReason
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type ConnectorDingTalkState = {
  apps: ConnectorDingTalkAppStatus[]
}

export type ConnectorDingTalkQrStartResult = {
  sessionId: string
  verificationUriComplete: string
  intervalSec: number
  expiresAt: number
  expiresInSec?: number
}

export type ConnectorDingTalkQrPollResult =
  | { status: 'pending'; nextIntervalSec: number }
  | { status: 'connected'; app: ConnectorDingTalkAppStatus; pairingCode?: string }
  | { status: 'expired' }
  | { status: 'denied'; message?: string }
  | { status: 'error'; error: string }

export type ConnectorDingTalkConnectResult =
  | { status: 'connected'; app: ConnectorDingTalkAppStatus; pairingCode?: string }
  | { status: 'auth_error'; error: string }

export type ConnectorDingTalkPerson = { staffId: string; name: string }
export type ConnectorDingTalkPeopleResult = { people: ConnectorDingTalkPerson[] }
export type ConnectorDingTalkDiagnosticsResult = { json: string }
export type ConnectorDingTalkPairingResult = {
  paired: boolean
  ownerStaffId?: string
  app?: ConnectorDingTalkAppStatus
}

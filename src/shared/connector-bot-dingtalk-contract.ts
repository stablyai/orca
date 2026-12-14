import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const DINGTALK_CONNECTOR_OFF = 'dingtalk_connector_off'
export const DINGTALK_SETUP_FAILED = 'dingtalk_setup_failed'
export const DINGTALK_CLIENT_AUTH_FAILED = 'dingtalk_client_auth_failed'
export const DINGTALK_APP_IN_USE = 'dingtalk_app_in_use'

export const DingTalkClientIdSchema = lazyZodSchema(() => z.string().trim().min(1).max(160))
export const DingTalkCredentialsSchema = lazyZodSchema(() =>
  z.object({
    clientId: DingTalkClientIdSchema,
    clientSecret: z.string().trim().min(1).max(512)
  })
)

export type DingTalkCredentials = z.infer<typeof DingTalkCredentialsSchema>
export type DingTalkPerson = { staffId: string; name: string }
export type DingTalkStreamState = 'connecting' | 'connected' | 'reconnecting' | 'auth_error' | 'off'

export const BotDingTalkAppSchema = lazyZodSchema(() =>
  z.object({ clientId: DingTalkClientIdSchema })
)
export type BotDingTalkApp = z.infer<typeof BotDingTalkAppSchema>

export type DingTalkConnectorState = {
  botId: string
  clientId: string
  connection: DingTalkStreamState
  ownerStaffId?: string
  ownerName?: string
  robotName?: string
  deliveryRejected?: boolean
  pairingCode?: string
}

export type DingTalkRegistration = {
  id: string
  intervalMs: number
  verificationUrl: string
  expiresAt: number
}

export type DingTalkRegistrationState = 'waiting' | 'ready' | 'expired' | 'failed'

const botId = () => ({ botId: z.string().min(1).max(160) })
export const DingTalkBotParam = lazyZodSchema(() => z.object(botId()))
export const DingTalkPeopleParam = lazyZodSchema(() =>
  z.object({ clientId: DingTalkClientIdSchema, query: z.string().trim().max(128) })
)
export const DingTalkConnectParam = lazyZodSchema(() => DingTalkCredentialsSchema.extend(botId()))
export const DingTalkRegistrationParam = lazyZodSchema(() => z.object({ id: z.uuid() }))

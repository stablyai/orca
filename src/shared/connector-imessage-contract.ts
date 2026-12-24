// Host support only. Permissions and the signed-in account still need verification.
export const IMESSAGE_HOST_CAPABILITY = 'connectors.imessage.self-chat.v1'

export type IMessageConnection = {
  source: 'imessage'
  generation: string
}

export type IMessageAccess = {
  readable: boolean
  automation: 'ask' | 'denied' | 'allowed' | 'closed'
  addresses: string[]
}

export type IMessageSetupView =
  | { step: 'local' | 'in-use' | 'expired' | 'waiting' | 'connected' | 'missing-chat' }
  | { step: 'access'; access: IMessageAccess }
  | { step: 'claim'; code: string; token: string; closed?: boolean }

export type IMessageProblem = 'not-ready' | 'chat' | 'database' | 'account'

export type IMessageCard = {
  problem?: IMessageProblem
  botId: string
  generation: string
  address: string
  dedicated: boolean
  status: 'connected' | 'paused' | 'permission' | 'signed-out'
  deliveryUnknown: boolean
  machineName: string
}

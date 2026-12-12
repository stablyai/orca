// Host support only. Permissions and the signed-in account still need verification.
export const IMESSAGE_HOST_CAPABILITY = 'connectors.imessage.self-chat.v1'

export type IMessageConnection = {
  source: 'imessage'
  generation: string
}

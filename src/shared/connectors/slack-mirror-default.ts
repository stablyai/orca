// Who began a Slack chat and whether it starts posting back to its thread.
import type { ConnectorAsker } from './connector-cloud-contract'
import type { ExternalConversationOpener } from './external-conversation-link'
import { slackPlaceOf } from './slack-mirror-state'

const MAX_OPENER_NAME = 80

/** Who began a conversation, from the delivery that started it. A D channel is a DM whatever kind
 *  the cloud gave it, since the cloud names a kind it can't tell apart 'channel'. */
export function conversationOpener(
  asker: ConnectorAsker,
  externalId: string
): ExternalConversationOpener {
  const name = asker.name?.slice(0, MAX_OPENER_NAME)
  const dm =
    asker.place.kind === 'direct_message' || slackPlaceOf(externalId)?.channelId.startsWith('D')
  return {
    role: asker.app ? 'member' : asker.role,
    ...(name ? { name } : {}),
    ...(dm ? { dm: true as const } : {})
  }
}

/** A new chat posts back when the bot's setting allows: always for the owner, and for others only
 *  in a channel thread; their DMs and group DMs (D or G channels, mpim) start off. A Slack Connect
 *  thread turns off at its first post (`mirrorExternal`). */
export function slackMirrorDefault(
  opener: ExternalConversationOpener,
  asker: Pick<ConnectorAsker, 'place'>,
  externalId: string,
  botSetting: boolean | undefined
): boolean {
  if (botSetting === false) {
    return false
  }
  if (opener.role === 'owner') {
    return true
  }
  const channelId = slackPlaceOf(externalId)?.channelId
  return (
    channelId !== undefined &&
    opener.dm !== true &&
    asker.place.kind !== 'direct_message' &&
    asker.place.kind !== 'group_message' &&
    !/^[DG]/.test(channelId)
  )
}

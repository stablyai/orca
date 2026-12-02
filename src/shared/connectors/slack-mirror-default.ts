// Whether a new Slack chat starts posting back to its thread, by who began it and where.
import type { ConnectorAsker } from './connector-cloud-contract'
import type { ExternalConversationOpener } from './external-conversation-link'
import { slackPlaceOf } from './slack-mirror-state'

/** A new chat posts back when the bot's setting allows, for the owner anywhere and for others in a
 *  channel thread; others' DMs and group DMs start off. A DM is a D channel or a direct or group
 *  message place; a G channel is a group DM unless the place says it is a (legacy) private channel.
 *  A Slack Connect thread turns off at its first post (`mirrorExternal`). */
export function slackMirrorDefault(
  opener: ExternalConversationOpener,
  place: ConnectorAsker['place']['kind'],
  externalId: string,
  botSetting: boolean | undefined
): boolean {
  if (botSetting === false || opener.role === 'owner') {
    return botSetting !== false
  }
  const channelId = slackPlaceOf(externalId)?.channelId ?? 'D'
  const dm =
    place === 'direct_message' ||
    place === 'group_message' ||
    channelId.startsWith('D') ||
    (channelId.startsWith('G') && place !== 'private_channel')
  return !dm
}

import { slackPlaceOf } from './slack-mirror-state'

/** Whether a conversation is a Slack direct message with the bot. The cloud names a DM by its
 *  channel twice (`T:D…:D…:UBOT`), and a thread by its ts (`T:C:ts:UBOT`), from where the message
 *  came, never from what anyone wrote in it. Another source's ids never read as Slack's. */
export function isSlackDirectMessage(conversation: {
  source: string
  externalId: string
}): boolean {
  if (conversation.source !== 'slack') {
    return false
  }
  const place = slackPlaceOf(conversation.externalId)
  return place !== null && place.threadTs === null && place.channelId.startsWith('D')
}

const DM_READ_LIMIT = 10
// The cloud's key for a DM's top level, exactly: team, DM channel, the channel again, the bot's user.
const TOP_LEVEL_DM_KEY = /^([A-Z0-9]+):(D[A-Z0-9]+):\2:[UW][A-Z0-9]+$/

/** Orca's note on a message at a DM's top level, where the cloud carries none of what came before
 *  (a reply to the bot's own earlier post included). The ref comes from the routed key, never from
 *  what anyone wrote. Null for a DM thread (connectorThreadNote's), any other place, or a key not in
 *  the cloud's exact shape. */
export function connectorDirectMessageNote(conversation: {
  source: string
  externalId: string
}): string | null {
  const key =
    conversation.source === 'slack' ? TOP_LEVEL_DM_KEY.exec(conversation.externalId) : null
  return key
    ? `Earlier messages in this DM didn't reach you. Before acting, read the recent ones, your own posts included: \`orca slack read slack:${key[1]}:${key[2]} --limit ${DM_READ_LIMIT}\``
    : null
}

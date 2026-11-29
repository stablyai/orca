import { slackPlaceOf } from './slack-mirror-state'

/** Whether an external id names a thread in a Slack channel: a DM, or an id this build can't read, doesn't. */
export function isSlackChannelThread(externalId: string): boolean {
  const place = slackPlaceOf(externalId)
  return Boolean(place?.threadTs && !place.channelId.startsWith('D'))
}

import type { SlackPlace } from './external-conversation-link'

export type { SlackPlace }

export type SlackConversationLike = {
  source: string
  externalId: string
  slackPlace?: SlackPlace
}

export const SLACK_ID = /^[A-Z0-9]+$/
export const SLACK_TS = /^\d+(?:\.\d+)?$/

export function isValidSlackPlace(place: SlackPlace): boolean {
  return (
    SLACK_ID.test(place.teamId) &&
    SLACK_ID.test(place.channelId) &&
    (place.threadTs === null ? place.channelId.startsWith('D') : SLACK_TS.test(place.threadTs))
  )
}

function validSlackPlace(
  teamId: string | undefined,
  channelId: string | undefined,
  threadPart: string | undefined
): SlackPlace | null {
  if (!teamId || !channelId || !SLACK_ID.test(teamId) || !SLACK_ID.test(channelId)) {
    return null
  }
  const threadTs = threadPart && SLACK_TS.test(threadPart) ? threadPart : null
  if (threadTs) {
    return { teamId, channelId, threadTs }
  }
  return channelId.startsWith('D') && threadPart === channelId
    ? { teamId, channelId, threadTs: null }
    : null
}

/** A Slack conversation's team, channel and thread from its external id (`T:C:ts:UBOT` for a
 *  thread, `T:D:D:UBOT` for a DM) or event subject (`T:C:ts`); null for opaque or invalid ids.
 *  Group DMs never arrive: the app has no mpim scope. */
export function parseSlackPlace(value: string | undefined): SlackPlace | null {
  if (!value) {
    return null
  }
  const parts = value.split(':')
  if (parts.length < 3 || parts.length > 4 || (parts.length === 4 && !parts[3])) {
    return null
  }
  return validSlackPlace(parts[0], parts[1], parts[2])
}

/** Alias kept for callers reading structured Slack external ids. */
export const slackPlaceOf = parseSlackPlace

/** Validated Slack coordinates from a cloud-stamped message ref (`slack:T:C:thread[:ts]`). */
export function slackPlaceOfRef(messageRef: string | undefined): SlackPlace | null {
  if (!messageRef) {
    return null
  }
  let parts: string[]
  try {
    parts = messageRef.split(':').map(decodeURIComponent)
  } catch {
    return null
  }
  if (
    parts[0] !== 'slack' ||
    parts.length < 4 ||
    parts.length > 5 ||
    (parts.length === 5 && !SLACK_TS.test(parts[4]!))
  ) {
    return null
  }
  return validSlackPlace(parts[1], parts[2], parts[3])
}

/** Resolved Slack coordinates for a Slack conversation, using persisted `slackPlace` for opaque ids. */
export function slackPlaceOfConversation(conversation: SlackConversationLike): SlackPlace | null {
  if (conversation.source !== 'slack') {
    return null
  }
  const parsed = parseSlackPlace(conversation.externalId)
  if (parsed) {
    return parsed
  }
  return conversation.slackPlace && isValidSlackPlace(conversation.slackPlace)
    ? conversation.slackPlace
    : null
}

/** Whether a Slack conversation is a channel thread (never a DM or an opaque id without coordinates). */
export function isSlackChannelThread(conversation: SlackConversationLike): boolean {
  const place = slackPlaceOfConversation(conversation)
  return place !== null && !place.channelId.startsWith('D') && place.threadTs !== null
}

/** Canonical `T:C:ts` key for a Slack thread conversation; null for DMs or unknown places. */
export function slackThreadKeyOf(conversation: SlackConversationLike): string | null {
  const place = slackPlaceOfConversation(conversation)
  return place?.threadTs ? `${place.teamId}:${place.channelId}:${place.threadTs}` : null
}

/** Validated `SlackPlace` from a cloud-stamped `messageRef` (or carried `later` sends) for an opaque Slack id. */
export function opaqueSlackPlaceFromRef(
  key: { source: string; externalId: string },
  messageRef: string | undefined,
  later?: readonly { asker?: { messageRef?: string } }[]
): SlackPlace | null {
  if (key.source !== 'slack' || parseSlackPlace(key.externalId) !== null) {
    return null
  }
  const direct = slackPlaceOfRef(messageRef)
  if (direct || !later?.length) {
    return direct
  }
  for (const next of later) {
    const place = slackPlaceOfRef(next.asker?.messageRef)
    if (place) {
      return place
    }
  }
  return null
}

/** Channel place descriptor for naming an adopted Slack channel thread; null for DMs or non-Slack. */
export function slackChannelPlaceOf(
  key: { source: string; externalId: string },
  slackPlace?: SlackPlace
): { kind: 'channel'; id: string } | null {
  const place = slackPlaceOfConversation({ ...key, ...(slackPlace ? { slackPlace } : {}) })
  return place && !place.channelId.startsWith('D') ? { kind: 'channel', id: place.channelId } : null
}

/** Validated `SlackPlace` from a Slack trigger `event.subject` when its conversation id is opaque. */
export function opaqueSlackPlaceFromEvent(
  event:
    | {
        source: string
        subject?: string
        conversation?: { source: string; externalId: string }
      }
    | undefined
): SlackPlace | null {
  return event?.source === 'slack' &&
    event.conversation?.source === 'slack' &&
    parseSlackPlace(event.conversation.externalId) === null
    ? parseSlackPlace(event.subject)
    : null
}

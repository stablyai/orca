// Presentation helpers for desktop-to-IM mirrored chats (Slack + Feishu / Lark).
import type { ConnectorMessageAsker } from '../connector-message-asker'
import type { ExternalConversationLink, SlackMirrorPost } from './external-conversation-link'
import { slackMirrorPostLine } from './slack-mirror-post-line'
import {
  slackMirrorAvailable,
  slackMirrorPostedAsker,
  slackMirrorView,
  type SlackMirrorCopy,
  type SlackMirrorView
} from './slack-mirror-state'

type MirrorLink = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'bot' | 'slackPlace' | 'opener' | 'mirrorChosen'
>

/** Whether a Feishu / Lark link is an owner DM topic explicitly opted into mirroring. */
export function isLarkOwnerDmMirrorLink(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'opener' | 'mirrorChosen'>
): boolean {
  return (
    link.source === 'lark' &&
    link.bot?.kind === 'bot' &&
    link.externalId.includes(':') &&
    link.opener?.role === 'owner' &&
    link.opener?.dm === true &&
    link.mirrorChosen === true
  )
}

/** Whether a bot chat's link supports mirroring Orca-typed desktop messages back to the thread. */
export function conversationMirrorAvailable(link: MirrorLink): boolean {
  return slackMirrorAvailable(link) || isLarkOwnerDmMirrorLink(link)
}

export function conversationMirrorPostedAsker(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'opener' | 'slackPlace'>
): ConnectorMessageAsker {
  if (link.source === 'lark') {
    return {
      source: 'lark',
      userId: 'owner',
      role: 'owner',
      place: {
        kind: link.opener?.dm ? 'direct_message' : 'channel',
        id: link.externalId
      }
    }
  }
  return slackMirrorPostedAsker(link)
}

export function conversationMirrorView(
  link: Pick<
    ExternalConversationLink,
    'source' | 'place' | 'opener' | 'mirror' | 'mirrorBlocked' | 'mirrorChosen' | 'mirrorExternal'
  >,
  botName: string,
  facts?: Parameters<typeof slackMirrorView>[2]
): SlackMirrorView {
  const view = slackMirrorView(link, botName, facts)
  if (link.source !== 'lark') {
    return view
  }
  const dm = link.opener?.dm === true
  const short: SlackMirrorCopy = dm
    ? { key: 'bots.lark.mirrorDm', text: 'Feishu / Lark DM' }
    : { key: 'bots.lark.mirrorConversation', text: 'Feishu / Lark topic' }
  return {
    ...view,
    short,
    heading: short,
    label: view.on
      ? dm
        ? { key: 'bots.lark.mirrorToDm', text: 'Also posts to your Feishu / Lark DM' }
        : { key: 'bots.lark.mirrorToConversation', text: 'Also posts to Feishu / Lark' }
      : { key: 'components.native-chat.slackMirror.off', text: 'Only in Orca' },
    detail: view.on
      ? dm
        ? {
            key: 'bots.lark.mirrorOwnDmAudience',
            text: 'Your messages, the bot’s replies, and worker reports sync to your Feishu / Lark DM topic. Tool calls stay in Orca.'
          }
        : {
            key: 'bots.lark.mirrorOwnTopicAudience',
            text: 'Your messages, the bot’s replies, and worker reports sync to this Feishu / Lark topic. Tool calls stay in Orca.'
          }
      : {
          key: 'bots.lark.mirrorInputOnly',
          text: 'Messages you type here stay in Orca and are not mirrored to Feishu / Lark.'
        },
    updateNeeded: false
  }
}

export function conversationMirrorPostLine(
  post: SlackMirrorPost | undefined,
  source: string
): ReturnType<typeof slackMirrorPostLine> {
  const line = slackMirrorPostLine(post)
  if (!line || source !== 'lark') {
    return line
  }
  return {
    ...line,
    copy:
      line.kind === 'posting'
        ? { key: 'bots.lark.posting', text: 'Posting to Feishu / Lark…' }
        : { key: 'bots.lark.postFailed', text: 'Not posted to Feishu / Lark' }
  }
}

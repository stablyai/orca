// Whether Orca posts its "Working on…" progress message in a bot's Slack conversations.
import { slackPlaceOf } from '../connectors/slack-mirror-state'

/** Its choices in order, as Settings offers them; absent is 'on'. */
export const BOT_SLACK_PROGRESS_CHOICES = ['on', 'off-in-dms', 'off'] as const
export type BotSlackProgress = (typeof BOT_SLACK_PROGRESS_CHOICES)[number]

/** Whether a bot's conversation shows the progress message, as its setting says. */
export function slackProgressShown(
  setting: BotSlackProgress | undefined,
  conversation: { source: string; externalId: string }
): boolean {
  if (conversation.source !== 'slack' || setting === undefined || setting === 'on') {
    return true
  }
  // A thread inside a DM is still in the DM.
  const inDm = slackPlaceOf(conversation.externalId)?.channelId.startsWith('D') === true
  return setting === 'off-in-dms' ? !inDm : false
}

/** The same for a linked conversation, by its bot's setting among `bots`; one with no bot shows it. */
export function slackProgressShownFor(
  bots: readonly { id: string; slackProgress?: BotSlackProgress }[] | undefined,
  link: { source: string; externalId: string; bot?: { botId: string } }
): boolean {
  const bot = link.bot && bots?.find((entry) => entry.id === link.bot?.botId)
  return slackProgressShown(bot?.slackProgress, link)
}

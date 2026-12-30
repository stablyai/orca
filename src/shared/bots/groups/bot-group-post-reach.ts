import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { BotFailureError } from '../core/bot-failure-copy'
import { botGroupCompactCommand } from './bot-group-compact-command'
import { blankIndentedMentions, botGroupAudience, roomMentions } from './bot-group-mentions'

/** Who a sent post reaches, and the command it is. */
export function botGroupPostReach(
  text: string,
  images: number,
  group: Parameters<typeof botGroupAudience>[1],
  bots: Parameters<typeof botGroupAudience>[2],
  expectedCompactBotIds?: readonly string[]
): {
  audience: string[]
  command?: NonNullable<ReturnType<typeof botGroupCompactCommand>>['command']
} {
  // An image needs an agent to look at it, so that post stays a message.
  const compact =
    images === 0 ? botGroupCompactCommand(text, roomMentions(text, group, bots)) : null
  const audience = botGroupAudience(
    stripSentImagePromptMarkers(blankIndentedMentions(text), images).slice(0, compact?.at),
    group,
    bots
  )
  // A name can move to another bot without changing the group revision.
  if (
    expectedCompactBotIds &&
    (!compact ||
      compact.command.instructions ||
      audience.length !== expectedCompactBotIds.length ||
      audience.some((id) => !expectedCompactBotIds.includes(id)))
  ) {
    throw new BotFailureError('groupChangedBeforeSend')
  }
  if (compact && audience.length === 0) {
    throw new BotFailureError('groupReplierNotMember')
  }
  return { audience, ...(compact ? { command: compact.command } : {}) }
}

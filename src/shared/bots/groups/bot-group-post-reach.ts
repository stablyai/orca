import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { BotFailureError } from '../core/bot-failure-copy'
import { botGroupCompactCommand } from './bot-group-compact-command'
import { blankIndentedMentions, botGroupAudience, roomMentions } from './bot-group-mentions'

/** Who a sent post reaches, and the command it is. */
export function botGroupPostReach(
  text: string,
  images: number,
  group: Parameters<typeof botGroupAudience>[1],
  bots: Parameters<typeof botGroupAudience>[2]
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
  if (compact && audience.length === 0) {
    throw new BotFailureError('groupReplierNotMember')
  }
  return { audience, ...(compact ? { command: compact.command } : {}) }
}

import { nativeChatReplyQuoteOf } from '../../native-chat/input/quotes/native-chat-reply-quote'
import {
  IMAGE_PROMPT_MARKER,
  imageReferencesToPromptMarkers,
  replaceSentImagePromptMarkers,
  stripSentImagePromptMarkers
} from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { BotFailureError } from '../core/bot-failure-copy'
import { botGroupCompactCommand } from './bot-group-compact-command'
import {
  blankIndentedMentions,
  botGroupAudience,
  botGroupDraftAudience,
  roomMentions
} from './bot-group-mentions'

type Room = Parameters<typeof botGroupAudience>[1]
type Bots = Parameters<typeof botGroupAudience>[2]

// Names match without regard to case. Only the exact spelling [Image #N] denotes an attachment,
// including on older hosts. Escape names while a real chip still has its own identity.
function protectNames(draft: string, count: number, group: Room, bots: Bots): string {
  const literal = (name: string) =>
    replaceSentImagePromptMarkers(name, (number, marker) =>
      number >= 1 && number <= count ? marker.toUpperCase() : marker
    )
  let from = nativeChatReplyQuoteOf(draft)?.label ? draft.indexOf('\n') : 0
  let result = literal(draft.slice(0, from))
  for (const { start, end, match } of roomMentions(blankIndentedMentions(draft), group, bots)) {
    if (match === 'member' || match === 'ambiguous') {
      result += draft.slice(from, start) + literal(draft.slice(start, end))
      from = end
    }
  }
  return result + draft.slice(from)
}

/** Remember an image post's addressed members before numbering its chips. Uploads may rewrite the text. */
export function botGroupPostPrompt(
  draft: string,
  imageIds: readonly string[],
  group: Room,
  bots: Bots
): { text: string; expected?: string[] } | null {
  const images = imageIds.length
  const audience =
    images > 0 && draft.includes('@') && botGroupDraftAudience(draft, group, bots, true)
  if (audience === 'invalid') {
    return null
  }
  const prompt =
    images > 0 && IMAGE_PROMPT_MARKER.test(draft) ? protectNames(draft, images, group, bots) : draft
  return {
    text: imageReferencesToPromptMarkers(prompt, imageIds),
    ...(audience && { expected: audience.ids })
  }
}

/** Who a sent post reaches, and the command it is. */
export function botGroupPostReach(
  text: string,
  images: number,
  group: Room,
  bots: Bots,
  expected?: readonly string[]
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
  if (
    expected &&
    (expected.length !== audience.length || expected.some((id, index) => id !== audience[index]))
  ) {
    throw new BotFailureError('groupMentionAmbiguous')
  }
  if (compact && audience.length === 0) {
    throw new BotFailureError('groupReplierNotMember')
  }
  return { audience, ...(compact ? { command: compact.command } : {}) }
}

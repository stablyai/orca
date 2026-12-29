import type { Bot } from '../../bot-types'
import type { BotGroup } from './bot-group-schema'
import { findMarkdownCodeBlocks } from '../../markdown/blank-markdown-sync'
import { botGroupSingleRecipient, roomMentions } from './bot-group-mentions'

// The whole word, so `@scope/name@5` leaves no `@5` behind and `@Injectable()` keeps its call, but
// short of a code span opening right after it: two touching backticks would merge the spans.
const UNKNOWN_WORD = /^@(?:[^\s`]*(?:\([^\s`()]*\)|[^\s`,.;:!?)])(?!`@))?/u

/** An answer to `botId`'s async question, addressed to it alone: its name goes on a line of its own
 *  so the answer's `> question` quote stays one, and every mention in the answer becomes inline
 *  code, which addresses no one. `null` when the post would still not reach just that member. */
export function botGroupAnswerDraft(
  botId: string,
  answer: string,
  group: Pick<BotGroup, 'members' | 'replyMode' | 'remoteMembers'>,
  bots: readonly Pick<Bot, 'id' | 'name'>[]
): string | null {
  // A name outside the room resolves to no member, so the recipient check below refuses it.
  const bot = bots.find((candidate) => candidate.id === botId)
  if (!bot) {
    return null
  }
  const draft = `@${bot.name}\n\n${answer}`
  // Last first, so earlier offsets hold.
  const addressed = roomMentions(draft, group, bots, findMarkdownCodeBlocks)
    .slice(1)
    .reduceRight((text, { start, end, match }) => {
      const rest = text.slice(start)
      const length = match === 'none' ? (UNKNOWN_WORD.exec(rest)?.[0].length ?? 1) : end - start
      return `${text.slice(0, start)}\`${rest.slice(0, length)}\`${rest.slice(length)}`
    }, draft)
  return botGroupSingleRecipient(addressed, group, bots, findMarkdownCodeBlocks) === botId
    ? addressed
    : null
}

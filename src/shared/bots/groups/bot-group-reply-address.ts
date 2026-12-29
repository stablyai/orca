import type { Bot } from '../../bot-types'
import { foldSearchText } from '../../locale-lowercase-index'
import { HEADING_OR_BREAK_LINE } from '../../markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd
} from '../../markdown/markdown-fence-scanner'

type Named = Pick<Bot, 'id' | 'name'>

const BLOCK_QUOTE_LINE = /^ {0,3}>/

const opensBlock = (line: string) =>
  BLOCK_QUOTE_LINE.test(line) ||
  HEADING_OR_BREAK_LINE.test(line) ||
  createMarkdownFenceTracker().consume(line)

/** `draft` after `@name` and a separator that no longer name in `room` continues with, so neither
 *  the draft nor words typed later complete that name. */
export function addressBotReply(name: string, draft: string, room: readonly Named[]): string {
  // On the name's line the block would turn to prose, and names in its code or quote would address.
  const words = draft.trimStart()
  if (opensBlock(words.slice(0, findMarkdownLineEnd(words, 0)))) {
    return `@${name}\n\n${words}`
  }
  const continues = (mark: string) => {
    const opening = foldSearchText(`${name}${mark}`)
    return room.some((member) => foldSearchText(member.name).startsWith(opening))
  }
  // Keep the existing line break where both separators collide, including for later typing.
  if (continues(' ') && continues(',')) {
    return `@${name}\n${draft}`
  }
  return botGroupMentionToken(name) + draft
}

// Tabs separate words in the parser and cannot appear in local or paired bot names.
export function botGroupMentionToken(name: string): string {
  return `@${name}\t`
}

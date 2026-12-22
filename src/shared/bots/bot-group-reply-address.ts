import type { Bot } from '../bot-types'

type Named = Pick<Bot, 'id' | 'name'>

/** `draft` after `@name` and a separator that no longer name in `room` continues with, so neither
 *  the draft nor words typed later complete that name. */
export function addressBotReply(
  name: string,
  draft: string,
  room: readonly Named[],
  kind: 'picked' | 'quoted'
): string {
  const continues = (mark: string) => {
    const opening = `${name}${mark}`.toLocaleLowerCase()
    return room.some((member) => member.name.toLocaleLowerCase().startsWith(opening))
  }
  const longer = continues(' ')
  // A quote or indented example must keep its line start. Preserve the newline fallback for later typing too.
  if ((longer && continues(',')) || /^(?:[ \t]*>| {4}| {0,3}\t)/u.test(draft)) {
    return `@${name}\n${draft}`
  }
  return kind === 'picked'
    ? botGroupMentionToken(name) + draft
    : `@${name}${longer ? ', ' : ' '}${draft}`
}

// Tabs separate words in the parser and cannot appear in local or paired bot names.
export function botGroupMentionToken(name: string): string {
  return `@${name}\t`
}

import type { Bot } from '../bot-types'

type Named = Pick<Bot, 'id' | 'name'>

/** `draft` after `@name` and a separator that no longer name in `room` continues with, so neither
 *  the draft nor words typed later complete that name. */
export function addressBotReply(name: string, draft: string, room: readonly Named[]): string {
  const continues = (mark: string) => {
    const opening = `${name}${mark}`.toLocaleLowerCase()
    return room.some((member) => member.name.toLocaleLowerCase().startsWith(opening))
  }
  if (!continues(' ')) {
    return `@${name} ${draft}`
  }
  // Names may hold spaces and commas, but never a line break.
  return `@${name}${continues(',') ? '\n' : ', '}${draft}`
}

// Tabs separate words in the parser and cannot appear in local or paired bot names.
export function botGroupMentionToken(name: string): string {
  return `@${name}\t`
}

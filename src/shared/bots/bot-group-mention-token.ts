import type { Bot } from '../bot-types'
import type { BotGroup } from './bot-group-schema'

export function botGroupReplyName(
  botId: string,
  group: Pick<BotGroup, 'members'>,
  bots: readonly Pick<Bot, 'id' | 'name'>[]
): string | undefined {
  return group.members.some((member) => member.botId === botId)
    ? bots.find((bot) => bot.id === botId)?.name
    : undefined
}

// A picked name must stay separate from what follows, including text typed after the pick.
export function botGroupMentionToken(
  name: string,
  members: readonly { name: string }[] = []
): string {
  const lower = name.toLocaleLowerCase()
  const taken = (separator: string) =>
    members.some(
      ({ name: other }) =>
        other[name.length] === separator &&
        other.slice(0, name.length).toLocaleLowerCase() === lower
    )
  if (!taken(' ')) {
    return `@${name}`
  }
  // Punctuation is legal in a name. A newline never is.
  const separator = [',', ':'].find((candidate) => !taken(candidate)) ?? '\n'
  return `@${name}${separator}`
}

/** A separator inserted by a group pick ends the query, even if later words match a longer name. */
export function isCompletedBotGroupPick(
  query: string,
  members: readonly { name: string }[]
): boolean {
  if (!/[,:] /.test(query)) {
    return false
  }
  let picked = ''
  for (const { name } of members) {
    if (
      name.length > picked.length &&
      query.startsWith(name) &&
      (query.startsWith(', ', name.length) || query.startsWith(': ', name.length))
    ) {
      picked = name
    }
  }
  return !!picked && `@${query}`.startsWith(`${botGroupMentionToken(picked, members)} `)
}

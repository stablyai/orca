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

// Tabs separate words in the parser and cannot appear in local or paired bot names.
export function botGroupMentionToken(name: string): string {
  return `@${name}\t`
}

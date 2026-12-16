import type { Bot } from '../bot-types'
import type { BotGroup } from './bot-group-record-schema'
import { BotFailureError } from './bot-failure-copy'

function topicWords(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

/** Only owner-configured topic phrases select members. Bot descriptions never participate. */
export function responsibleMember(
  prose: string,
  group: Pick<BotGroup, 'members' | 'responsibility'>,
  bots: readonly (Pick<Bot, 'id'> & Partial<Pick<Bot, 'paused'>>)[]
): string | undefined {
  const settings = group.responsibility
  if (!settings) {
    return undefined
  }
  const members = new Set(group.members.map((member) => member.botId))
  const available = (id: string) =>
    members.has(id) && bots.some((bot) => bot.id === id && !bot.paused)
  const words = ` ${topicWords(prose)} `
  const matching = settings.topics.filter(
    ({ botId, text: topics }) =>
      available(botId) &&
      topics.split(/[,，]/u).some((topic) => {
        const phrase = topicWords(topic)
        return phrase !== '' && words.includes(` ${phrase} `)
      })
  )
  const [match] = matching
  if (match && matching.length === 1) {
    return match.botId
  }
  const fallback = settings.fallbackBotId
  return fallback && available(fallback) ? fallback : undefined
}

/** The member a send holds responsible for its prose; the failure a room without one reports. */
export function requireResponsibleMember(
  prose: string,
  group: Pick<BotGroup, 'members' | 'responsibility'>,
  bots: readonly (Pick<Bot, 'id'> & Partial<Pick<Bot, 'paused'>>)[]
): string {
  const id = responsibleMember(prose, group, bots)
  if (!id) {
    throw new BotFailureError('groupResponsibilityUnresolved')
  }
  return id
}

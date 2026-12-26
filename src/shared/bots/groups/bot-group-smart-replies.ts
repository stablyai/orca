import type { Bot } from '../../bot-types'
import type { BotGroup, BotGroupMessage } from './bot-group-schema'
import { remoteMemberKey, roomMentions, botGroupQuotedReplyDraft } from './bot-group-mentions'
import { isBotGroupPersonPost } from './bot-group-turn-takeovers'

type Member = Pick<Bot, 'id' | 'name' | 'paused'>
export type SmartReplyRequest = {
  message: string
  members: { name: string; topics: string }[]
  previous?: { name: string; question: string; reply: string }
}

export function smartReplyMembers(group: BotGroup, bots: readonly Member[]) {
  const topics = group.replyMode.kind === 'mentions' ? group.replyMode.smart : undefined
  return [
    ...bots.filter((bot) => !bot.paused && group.members.some((m) => m.botId === bot.id)),
    ...(group.remoteMembers ?? []).map((m) => ({ id: remoteMemberKey(m), name: m.name }))
  ].map(({ id, name }) => ({ id, name, topics: topics?.[id] ?? '' }))
}

function recentRecipient(group: BotGroup, messages: readonly BotGroupMessage[], now: number) {
  const last = messages.findLast(isBotGroupPersonPost)
  if (
    !last ||
    last.groupId !== group.id ||
    last.command ||
    last.createdAt > now ||
    now - last.createdAt > 15 * 60_000 ||
    last.turns.length + (last.remoteAsks?.length ?? 0) !== 1
  ) {
    return null
  }
  const turn = last.turns[0]
  if (
    turn &&
    !turn.revoked &&
    !turn.error &&
    !turn.failure &&
    group.members.some((m) => m.botId === turn.botId && m.sessionId === turn.sessionId)
  ) {
    return { id: turn.botId, question: last.text, reply: turn.reply ?? '' }
  }
  const ask = last.remoteAsks?.[0]
  if (
    ask?.state === 'sent' &&
    !ask.stopped &&
    group.remoteMembers?.some(
      (m) => remoteMemberKey(m) === remoteMemberKey(ask) && m.chatSessionId === ask.chatSessionId
    )
  ) {
    return {
      id: remoteMemberKey(ask),
      question: last.text,
      reply: ask.reply?.kind === 'answer' ? ask.reply.text : ''
    }
  }
  return null
}

export function smartReplyPlan(
  group: BotGroup,
  bots: readonly Member[],
  messages: readonly BotGroupMessage[],
  draft: string,
  now: number
) {
  if (group.replyMode.kind !== 'mentions' || !group.replyMode.smart) {
    return null
  }
  const text = draft.trim()
  if (!text || text.startsWith('/') || roomMentions(text, group, bots).length) {
    return null
  }
  const members = smartReplyMembers(group, bots)
  const lower = text.toLowerCase()
  const scores = members.map(({ name, topics }) => {
    const terms = new Set(
      (topics || name)
        .split(/[,，、]/u)
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean)
    )
    return [...terms].filter((term) => lower.includes(term)).length
  })
  const best = Math.max(0, ...scores)
  const matches = members.filter((_, index) => best > 0 && scores[index] === best)
  const previous = recentRecipient(group, messages, now)
  const last = members.find((m) => m.id === previous?.id)
  let pick: (typeof members)[number] | undefined
  if (members.length === 1) {
    pick = members[0]
  } else if (matches.length === 1) {
    pick = matches[0]
  } else if (matches.length === 0 && text.length <= 80) {
    pick = last
  }
  return {
    members,
    pick,
    previous:
      last && previous
        ? {
            name: last.name,
            question: previous.question.slice(0, 400),
            reply: previous.reply.slice(-400)
          }
        : undefined
  }
}

export async function smartReplyText(
  group: BotGroup,
  bots: readonly Member[],
  messages: readonly BotGroupMessage[],
  text: string,
  choose: (request: SmartReplyRequest) => Promise<number | null>
): Promise<string | null> {
  const plan = smartReplyPlan(group, bots, messages, text, Date.now())
  if (!plan) {
    return text
  }
  let pick = plan.pick
  if (!pick && plan.members.length > 1) {
    const index = await choose({
      message: text.slice(0, 1500),
      members: plan.members.map(({ name, topics }) => ({ name, topics })),
      previous: plan.previous
    })
    if (index !== null) {
      pick = plan.members[index]
    }
  }
  if (!pick) {
    return null
  }
  const sent = botGroupQuotedReplyDraft(pick.id, text, group, bots)
  return sent === text ? null : sent
}

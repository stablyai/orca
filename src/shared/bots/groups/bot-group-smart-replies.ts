import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { replaceImageReferences } from '../../native-chat/attachments/native-chat-image-reference'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'
import { BOT_GROUP_TEXT_LIMIT } from './bot-group-command-schemas'
import type { Bot } from '../../bot-types'
import type { BotGroup, BotGroupMessage } from './bot-group-schema'
import { remoteMemberKey, roomMentions, botGroupQuotedReplyDraft } from './bot-group-mentions'
import { isBotGroupPersonPost } from './bot-group-turn-takeovers'

type Member = Pick<Bot, 'id' | 'name' | 'paused'>
const storePath = new RegExp(`${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]`, 'i')
const fileReference = /@(?:[\\/~]|[a-zA-Z]:[\\/])/

function hasAttachment(text: string) {
  return (
    storePath.test(text) ||
    fileReference.test(text) ||
    NATIVE_CHAT_QUOTED_FILE_REFERENCE.test(text) ||
    replaceImageReferences(text, () => '') !== text
  )
}

const FOLLOW_UP_MS = 15 * 60_000

export function smartReplyWindow(messages: readonly BotGroupMessage[]) {
  const last = messages.findLast(isBotGroupPersonPost)
  return last ? { start: last.createdAt, deadline: last.createdAt + FOLLOW_UP_MS } : null
}

const word = /[\p{Script=Latin}\p{M}\p{N}_]/u

function matchesTerm(text: string, term: string): boolean {
  const left = word.test(term[0])
  const right = word.test(term.at(-1) ?? '')
  for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + 1)) {
    if (left && i > 0 && word.test(text[i - 1])) {
      continue
    }
    if (!right || !word.test(text[i + term.length] ?? '')) {
      return true
    }
  }
  return false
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
    now - last.createdAt >= FOLLOW_UP_MS ||
    last.turns.length + (last.remoteAsks?.length ?? 0) !== 1
  ) {
    return null
  }
  const exchange = (id: string, reply: string) => ({
    id,
    // Keep the local follow-up even when neither excerpt may leave the host.
    excerpts:
      last.images?.length || hasAttachment(last.text) || hasAttachment(reply)
        ? undefined
        : { question: last.text.slice(0, 400), reply: reply.slice(-400) }
  })
  const turn = last.turns[0]
  if (
    turn &&
    !turn.revoked &&
    !turn.error &&
    !turn.failure &&
    group.members.some((m) => m.botId === turn.botId && m.sessionId === turn.sessionId)
  ) {
    return exchange(turn.botId, turn.reply ?? '')
  }
  const ask = last.remoteAsks?.[0]
  if (
    ask?.state === 'sent' &&
    !ask.stopped &&
    group.remoteMembers?.some(
      (m) => remoteMemberKey(m) === remoteMemberKey(ask) && m.chatSessionId === ask.chatSessionId
    )
  ) {
    return exchange(remoteMemberKey(ask), ask.reply?.kind === 'answer' ? ask.reply.text : '')
  }
  return null
}

export function smartReplyPlan(
  group: BotGroup,
  bots: readonly Member[],
  messages: readonly BotGroupMessage[],
  draft: string,
  now: number,
  localOnly = false
) {
  if (group.replyMode.kind !== 'mentions' || !group.replyMode.smart) {
    return null
  }
  const text = draft.trim()
  if (
    !text ||
    text.startsWith('/') ||
    roomMentions(text, group, bots).some((mention) => mention.leading || mention.match !== 'none')
  ) {
    return null
  }
  const attachments = localOnly || hasAttachment(text)
  const members = smartReplyMembers(group, bots).filter(
    ({ id }) => !attachments || group.members.some((member) => member.botId === id)
  )
  const lower = text.toLowerCase()
  const scores = members.map(({ name, topics }) => {
    const terms = new Set(
      (topics || name)
        .split(/[,，、]/u)
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean)
    )
    return [...terms].filter((term) => matchesTerm(lower, term)).length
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
    attachments,
    previous: last && previous?.excerpts ? { name: last.name, ...previous.excerpts } : undefined
  }
}

export async function smartReplyText(
  group: BotGroup,
  bots: readonly Member[],
  messages: readonly BotGroupMessage[],
  text: string,
  choose: (plan: NonNullable<ReturnType<typeof smartReplyPlan>>) => Promise<string | null>,
  constraints?: { expectedRecipient?: string; localOnly?: boolean }
): Promise<string | null> {
  const plan = smartReplyPlan(group, bots, messages, text, Date.now(), constraints?.localOnly)
  if (!plan) {
    return text
  }
  // A newer post can change the host's pick without changing the group revision.
  if (constraints?.expectedRecipient && plan.pick?.id !== constraints.expectedRecipient) {
    return null
  }
  const address = (id: string) => {
    const sent = botGroupQuotedReplyDraft(id, text, group, bots)
    return sent && sent !== text && sent.length <= BOT_GROUP_TEXT_LIMIT ? sent : null
  }
  if (plan.pick) {
    return address(plan.pick.id)
  }
  // Check every possible provider choice before disclosing the draft.
  if (plan.attachments || plan.members.length < 2 || !plan.members.every(({ id }) => address(id))) {
    return null
  }
  const id = await choose(plan)
  return id && plan.members.some((member) => member.id === id) ? address(id) : null
}

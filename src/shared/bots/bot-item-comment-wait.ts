// The card where the answer to the owner's newest comment will show: what that comment's chat is doing
// until then, from its host's status feed. Null whenever the host doesn't say.
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { BotChatTranslate as Translate } from './bot-chat-tree'
import type { BotItem, BotItemEvent } from './bot-items'
import { usageLimitStopOf, usageLimitStopText } from './bot-usage-limit-stop'

/** The owner's newest comment as its chat has it: `sessionId`, the chat it was mailed to; `read` once the
 *  agent took it in; `turnAt`, when the running reply it joined midway began. */
export type BotItemCommentMail = {
  eventId: string
  sessionId: string
  read?: true
  turnAt?: number
}

type CommentEvent = Pick<BotItemEvent, 'actor' | 'data'> & { kind: string }

/** The newest comment by the owner or a teammate, until an agent comments or the item closes. */
export function botItemUnansweredComment<T extends CommentEvent>(events: readonly T[]): T | null {
  const last = events.findLast(
    ({ kind, data }) =>
      kind === 'commented' || (kind === 'status' && (data.to === 'done' || data.to === 'canceled'))
  )
  return last?.kind === 'commented' && last.actor.kind === 'owner' ? last : null
}

/** The first comment by an agent after comment `id`. */
export function botItemAnswerTo<T extends CommentEvent & { id: string }>(
  events: readonly T[],
  id: string
): T | undefined {
  const at = events.findIndex((event) => event.id === id)
  return at === -1
    ? undefined
    : events.find(
        ({ kind, actor }, index) => index > at && kind === 'commented' && actor.kind === 'bot'
      )
}

/** The item's mail for `comment`; an older read's can still name the comment before it. */
export function botItemCommentMailOf(
  item: Pick<BotItem, 'commentMail'>,
  comment: Pick<BotItemEvent, 'id'> | null
): BotItemCommentMail | undefined {
  return comment && item.commentMail?.eventId === comment.id ? item.commentMail : undefined
}

/** `sentAt` and the feed's times are the same host's clock. */
export function botItemCommentWaitText(
  mail: BotItemCommentMail | undefined,
  sentAt: number,
  chat: AgentSessionStatusSummary | undefined,
  now: number,
  t: Translate
): string | null {
  if (!mail || !chat) {
    return null
  }
  const owned = chat.hostExecutionOwned === true
  const inReply =
    owned &&
    (chat.openedByItemEvents?.includes(mail.eventId) === true ||
      (mail.turnAt !== undefined && chat.statusStartedAt === mail.turnAt))
  if (mail.read && !inReply) {
    // The reply that had it ended.
    return null
  }
  const working = owned && chat.status === 'working'
  if (working && chat.compacting) {
    return t('bots.items.commentWait.compacting', 'Compacting the chat…')
  }
  if (owned && chat.status === 'attention') {
    return t('bots.items.commentWait.attention', 'Waiting for you in the chat')
  }
  if (inReply) {
    return working ? t('bots.items.commentWait.working', 'Working on this…') : null
  }
  if (chat.hostExecutionPhase === 'starting') {
    return t('bots.items.commentWait.starting', 'Starting up…')
  }
  if (working) {
    // A reply begun after the comment, without it: the host hasn't said what it is about.
    return chat.statusStartedAt !== undefined && chat.statusStartedAt < sentAt
      ? t('bots.items.commentWait.busy', 'Finishing something else…')
      : null
  }
  const stop = usageLimitStopOf(chat, now)
  return stop ? usageLimitStopText(t, stop) : null
}

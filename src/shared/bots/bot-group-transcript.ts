import type { BotGroup, BotGroupMessage } from './bot-group'
import type { BotGroupPostedReply } from './bot-group-schema'
import type { BotGroupReplyRefresh } from './bot-group-command-schemas'

export type BotGroupTranscript = {
  group: BotGroup
  messages: BotGroupMessage[]
  /** Replies whose wakes are outside the page, and newly posted replies in retained history. */
  replies?: BotGroupPostedReply[]
  repliesNeedPruning?: boolean
  replyCursor?: number
  hasEarlier: boolean
}

/** A refresh can pick up replies posted in pages the reader has kept. */
export function botGroupReplyRefresh(
  data: BotGroupTranscript | null,
  groupId: string,
  threadId: string | undefined
): BotGroupReplyRefresh | undefined {
  const last = data?.messages.at(-1)
  return last?.groupId === groupId && last.threadId === threadId && data?.replyCursor !== undefined
    ? { afterId: data.replyCursor, throughSequence: last.sequence, revision: data.group.revision }
    : undefined
}

function mergeReplies(
  current: BotGroupTranscript,
  { page, loadingEarlier }: Extract<BotGroupTranscriptAction, { kind: 'recent' | 'earlier' }>
) {
  // An earlier request already in flight can still bring in the anchor of a newly committed reply.
  const first = loadingEarlier
    ? 0
    : Math.min(current.messages[0]?.sequence ?? Infinity, page.messages[0]?.sequence ?? Infinity)
  if (!page.replies?.length) {
    const replies =
      current.repliesNeedPruning && !loadingEarlier
        ? current.replies?.filter((reply) => reply.order.after >= first)
        : current.replies
    return { replies, repliesNeedPruning: current.repliesNeedPruning && loadingEarlier }
  }
  const byOperation = new Map(current.replies?.map((reply) => [reply.turn.operationId, reply]))
  for (const reply of page.replies) {
    byOperation.set(reply.turn.operationId, reply)
  }
  const replies = [...byOperation.values()].filter((reply) => reply.order.after >= first)
  return { replies, repliesNeedPruning: loadingEarlier }
}

export type BotGroupTranscriptAction =
  /** The latest page from a read. */
  | { kind: 'recent'; page: BotGroupTranscript; loadingEarlier?: boolean }
  /** An older page, loaded on request. */
  | { kind: 'earlier'; page: BotGroupTranscript; loadingEarlier?: boolean }
  | { kind: 'sent'; message: BotGroupMessage }
  | { kind: 'group'; group: BotGroup }

function upsert(
  messages: readonly BotGroupMessage[],
  incoming: readonly BotGroupMessage[]
): BotGroupMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]))
  for (const message of incoming) {
    byId.set(message.id, message)
  }
  return [...byId.values()].sort((left, right) => left.sequence - right.sequence)
}

function sameMembers(left: BotGroup, right: BotGroup): boolean {
  const sessions = new Set(left.members.map((member) => member.sessionId))
  return (
    left.members.length === right.members.length &&
    right.members.every((member) => sessions.has(member.sessionId))
  )
}

/** How newer metadata lands: older revisions are stale, and a member change voids loaded rows. */
function acceptance(current: BotGroupTranscript, group: BotGroup): 'stale' | 'members' | 'same' {
  return group.revision < current.group.revision
    ? 'stale'
    : sameMembers(current.group, group)
      ? 'same'
      : 'members'
}

/** The one place a room's loaded transcript changes, shared by desktop and mobile. */
export function reduceBotGroupTranscript(
  current: BotGroupTranscript | null,
  action: BotGroupTranscriptAction
): BotGroupTranscript | null {
  if (!current) {
    return action.kind === 'recent' ? action.page : current
  }
  if (action.kind === 'sent') {
    return { ...current, messages: upsert(current.messages, [action.message]) }
  }
  const group = action.kind === 'group' ? action.group : action.page.group
  const accepted = acceptance(current, group)
  if (accepted === 'stale') {
    return current
  }
  switch (action.kind) {
    case 'recent': {
      const { page } = action
      // Older pages stay only while they still join the new page and no member left, since leaving rewrites their turns.
      const joins =
        page.messages.length === 0 ||
        current.messages.some((message) => message.id === page.messages[0].id)
      return accepted === 'same' && joins
        ? {
            ...current,
            group,
            messages: upsert(current.messages, page.messages),
            ...mergeReplies(current, action),
            replyCursor: page.replyCursor
          }
        : { ...page, ...mergeReplies({ ...page, replies: undefined }, action) }
    }
    case 'earlier':
      return accepted === 'same'
        ? {
            ...current,
            hasEarlier: action.page.hasEarlier,
            messages: upsert(current.messages, action.page.messages),
            ...mergeReplies(current, action)
          }
        : current
    case 'group':
      // A member change waits for the next read, which brings the rows that change rewrote.
      return accepted === 'same' ? { ...current, group } : current
  }
}

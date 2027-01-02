import { structuralValuesEqual } from '../../collections/structural-value-equality'
import type { BotGroup, BotGroupMessage } from './bot-group'
import type { BotGroupPostedReply } from './bot-group-schema'
import type { BotGroupReplyRange } from './bot-group-command-schemas'

export type BotGroupTranscript = {
  group: BotGroup
  messages: BotGroupMessage[]
  replies?: BotGroupPostedReply[]
  nextReply?: BotGroupReplyRange['after']
  replyCursor?: number
  beforeSequence?: number
  /** Client-only (`bots.groups.read` omits it): first sequence refreshed by the newest recent page. */
  recentFromSequence?: number
  hasEarlier: boolean
}

export type ReadRoom = (query: {
  beforeSequence?: number
  includeReplies: true
  replyRange?: BotGroupReplyRange
}) => Promise<BotGroupTranscript>

/** Whether the loaded posts hold the page's first one, so none are missing between them. */
function joinsPage(current: BotGroupTranscript, page: BotGroupTranscript): boolean {
  const first = page.messages[0]
  return (
    !first ||
    current.messages.some(({ id, sequence }) => id === first.id && sequence === first.sequence)
  )
}

export async function readBotGroupTranscript(
  read: ReadRoom,
  current: BotGroupTranscript | null,
  beforeSequence?: number,
  isCurrent = () => true
): Promise<BotGroupTranscript> {
  const result = await read({ beforeSequence, includeReplies: true })
  const page = beforeSequence === undefined ? result : { ...result, beforeSequence }
  const { messages, replyCursor: throughId } = page
  const first = messages[0]?.sequence
  const last = messages.at(-1)?.sequence
  if (!first || !last || !throughId) {
    return page
  }
  const retained =
    beforeSequence === undefined &&
    current?.group.hostId === page.group.hostId &&
    current.group.id === page.group.id &&
    sameMembers(current.group, page.group) &&
    joinsPage(current, page)
      ? current
      : null
  const range: BotGroupReplyRange = {
    first: retained?.messages[0]?.sequence ?? first,
    last,
    afterId: retained?.replyCursor,
    throughId
  }
  const replies: BotGroupPostedReply[] = []
  while ((range.afterId ?? 0) < range.throughId && isCurrent()) {
    const batch = await read({ includeReplies: true, replyRange: range })
    replies.push(...(batch.replies ?? []))
    if (!batch.nextReply) {
      break
    }
    range.after = batch.nextReply
  }
  return replies.length ? { ...page, replies } : page
}

export function earlierBotGroupPage(
  read: ReadRoom,
  apply: (action: BotGroupTranscriptAction) => void,
  onError: (error: unknown) => void,
  isCurrent: () => boolean
) {
  let loading: Promise<boolean> | null = null
  const load = async (data: BotGroupTranscript): Promise<boolean> => {
    const before = data.messages[0]?.sequence
    const page = await readBotGroupTranscript(read, null, before, isCurrent).catch(
      (error: unknown) => isCurrent() && onError(error)
    )
    loading = null
    if (page && isCurrent()) {
      apply({ kind: 'earlier', page })
    }
    return Boolean(page && acceptsEarlierBotGroupPage(data, page))
  }
  /** Whether the page joins `data`; one refused for its group ends a search. A call while one is read
   *  waits for that one. */
  return (data: BotGroupTranscript | null): Promise<boolean> =>
    isCurrent() && data?.hasEarlier ? (loading ??= load(data)) : Promise.resolve(false)
}

function mergeReplies(current: BotGroupTranscript, incoming: BotGroupTranscript) {
  if (!incoming.replies?.length) {
    return current.replies
  }
  const byOperation = new Map(current.replies?.map((reply) => [reply.turn.operationId, reply]))
  incoming.replies.forEach((reply) => byOperation.set(reply.turn.operationId, reply))
  return [...byOperation.values()]
}

export type BotGroupTranscriptAction =
  /** The latest page from a read. */
  | { kind: 'recent'; page: BotGroupTranscript }
  /** An older page, loaded on request. */
  | { kind: 'earlier'; page: BotGroupTranscript }
  | { kind: 'sent'; message: BotGroupMessage }
  | { kind: 'group'; group: BotGroup }

function upsert(
  messages: BotGroupMessage[],
  incoming: readonly BotGroupMessage[]
): BotGroupMessage[] {
  const offset = messages.length - incoming.length
  let byId: Map<string, BotGroupMessage> | undefined
  for (const [index, post] of incoming.entries()) {
    if (!byId && offset >= 0 && structuralValuesEqual(messages[offset + index], post)) {
      continue
    }
    byId ??= new Map(messages.map((message) => [message.id, message]))
    if (!structuralValuesEqual(byId.get(post.id), post)) {
      byId.set(post.id, post)
    }
  }
  return byId ? [...byId.values()].sort((left, right) => left.sequence - right.sequence) : messages
}

// Don't walk other rooms or former members to save a render in this one.
function recentGroup(previous: BotGroup, group: BotGroup): BotGroup {
  if (group.threads?.length || group.formerSessionIds?.length) {
    return group
  }
  return structuralValuesEqual(previous, group) ? previous : group
}

function sameMembers(left: BotGroup, right: BotGroup): boolean {
  const sessions = new Set(left.members.map((member) => member.sessionId))
  return (
    left.members.length === right.members.length &&
    right.members.every((member) => sessions.has(member.sessionId))
  )
}

/** Whether a post to either reaches the same bots, answering the same way. */
export const sameBotGroupAudience = (left: BotGroup, right: BotGroup): boolean =>
  sameMembers(left, right) &&
  structuralValuesEqual(left.remoteMembers ?? [], right.remoteMembers ?? []) &&
  structuralValuesEqual(left.replyMode, right.replyMode)

/** How newer metadata lands: older revisions are stale, and a member change voids loaded rows. */
function acceptance(current: BotGroupTranscript, group: BotGroup): 'stale' | 'members' | 'same' {
  return group.revision < current.group.revision
    ? 'stale'
    : sameMembers(current.group, group)
      ? 'same'
      : 'members'
}

export function acceptsEarlierBotGroupPage(
  current: BotGroupTranscript,
  page: BotGroupTranscript
): boolean {
  return (
    page.beforeSequence === current.messages[0]?.sequence &&
    page.group.id === current.group.id &&
    page.group.hostId === current.group.hostId &&
    acceptance(current, page.group) === 'same'
  )
}

const withRecentFrom = (page: BotGroupTranscript): BotGroupTranscript => ({
  ...page,
  recentFromSequence: page.messages[0]?.sequence
})

/** The one place a room's loaded transcript changes, shared by desktop and mobile. */
export function reduceBotGroupTranscript(
  current: BotGroupTranscript | null,
  action: BotGroupTranscriptAction
): BotGroupTranscript | null {
  if (!current) {
    return action.kind === 'recent' ? withRecentFrom(action.page) : current
  }
  if (action.kind === 'sent') {
    return { ...current, messages: upsert(current.messages, [action.message]) }
  }
  if (action.kind === 'earlier') {
    return acceptsEarlierBotGroupPage(current, action.page)
      ? {
          ...current,
          hasEarlier: action.page.hasEarlier,
          // Loaded lines are newer: one may have moved down since this page was read.
          messages: upsert(action.page.messages, current.messages),
          replies: mergeReplies(current, action.page),
          recentFromSequence: current.recentFromSequence ?? current.messages[0]?.sequence
        }
      : current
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
      return accepted === 'same' && joinsPage(current, page)
        ? {
            ...current,
            group: recentGroup(current.group, group),
            messages: upsert(current.messages, page.messages),
            replies: mergeReplies(current, page),
            replyCursor: page.replyCursor,
            recentFromSequence: page.messages[0]?.sequence
          }
        : withRecentFrom(page)
    }
    case 'group':
      // A member change waits for the next read, which brings the rows that change rewrote.
      return accepted === 'same' ? { ...current, group } : current
  }
}

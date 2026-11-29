import type { BotGroup, BotGroupMessage } from './bot-group'
import type { BotGroupPostedReply } from './bot-group-schema'
import type { BotGroupReplyRange } from './bot-group-command-schemas'

export type BotGroupSessionLocation = {
  workspaceId: string
  launchDirectory?: string
}

export function buildBotGroupMemberSessionRefs(
  group: Pick<BotGroup, 'members' | 'formerSessionIds'> | undefined,
  messages: readonly Pick<BotGroupMessage, 'turns'>[],
  sessionLocations?: Readonly<Record<string, BotGroupSessionLocation>>
) {
  if (!group) {
    return []
  }
  const toRef = (botId: string, sessionId: string, retired?: boolean) => {
    const loc = sessionLocations?.[sessionId]
    return {
      botId,
      sessionId,
      ...(retired ? { retired: true } : {}),
      ...(loc
        ? {
            persistedWorkspaceId: loc.workspaceId,
            ...(loc.launchDirectory ? { persistedLaunchDirectory: loc.launchDirectory } : {})
          }
        : {})
    }
  }
  const bySession = new Map<string, ReturnType<typeof toRef>>()
  for (const member of group.members) {
    bySession.set(member.sessionId, toRef(member.botId, member.sessionId))
  }
  for (const sessionId of group.formerSessionIds ?? []) {
    if (!bySession.has(sessionId)) {
      bySession.set(sessionId, toRef('', sessionId, true))
    }
  }
  for (const message of messages) {
    for (const turn of message.turns) {
      const current = bySession.get(turn.sessionId)
      bySession.set(turn.sessionId, toRef(turn.botId, turn.sessionId, current?.retired))
    }
  }
  return [...bySession.values()]
}

export type BotGroupTranscript = {
  group: BotGroup
  messages: BotGroupMessage[]
  replies?: BotGroupPostedReply[]
  nextReply?: BotGroupReplyRange['after']
  replyCursor?: number
  beforeSequence?: number
  hasEarlier: boolean
  sessionLocations?: Record<string, BotGroupSessionLocation>
}

export type ReadRoom = (query: {
  beforeSequence?: number
  includeReplies: true
  replyRange?: BotGroupReplyRange
}) => Promise<BotGroupTranscript>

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
    (current.messages.at(-1)?.sequence ?? 0) >= first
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
  setError: (message: string) => void,
  isCurrent: () => boolean
) {
  let loading = false
  return async (data: BotGroupTranscript | null) => {
    if (!isCurrent() || loading || !data?.hasEarlier) {
      return
    }
    loading = true
    const before = data.messages[0]?.sequence
    const page = await readBotGroupTranscript(read, null, before, isCurrent).catch(
      (error: unknown) => isCurrent() && setError(String(error))
    )
    loading = false
    if (page && isCurrent()) {
      apply({ kind: 'earlier', page })
    }
  }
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
  if (
    offset >= 0 &&
    incoming.every((post, index) => {
      const prior = messages[offset + index]
      return (
        post === prior || (post.id === prior.id && JSON.stringify(post) === JSON.stringify(prior))
      )
    })
  ) {
    return messages
  }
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

function mergeSessionLocations(
  kept: Readonly<Record<string, BotGroupSessionLocation>> | undefined,
  incoming: Readonly<Record<string, BotGroupSessionLocation>> | undefined
): Record<string, BotGroupSessionLocation> | undefined {
  if (!kept && !incoming) {
    return undefined
  }
  return { ...kept, ...incoming }
}

function retainPageSessionLocations(
  previous: Readonly<Record<string, BotGroupSessionLocation>> | undefined,
  page: BotGroupTranscript
): Record<string, BotGroupSessionLocation> | undefined {
  if (!previous) {
    return page.sessionLocations
  }
  const referenced = new Set<string>()
  for (const member of page.group.members) {
    referenced.add(member.sessionId)
  }
  for (const sessionId of page.group.formerSessionIds ?? []) {
    referenced.add(sessionId)
  }
  for (const message of page.messages) {
    for (const turn of message.turns) {
      referenced.add(turn.sessionId)
    }
  }
  const kept: Record<string, BotGroupSessionLocation> = {}
  for (const sessionId of referenced) {
    const loc = previous[sessionId]
    if (loc) {
      kept[sessionId] = loc
    }
  }
  const merged = { ...kept, ...page.sessionLocations }
  return Object.keys(merged).length > 0 ? merged : undefined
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
            replies: mergeReplies(current, page),
            replyCursor: page.replyCursor,
            ...(mergeSessionLocations(current.sessionLocations, page.sessionLocations)
              ? {
                  sessionLocations: mergeSessionLocations(
                    current.sessionLocations,
                    page.sessionLocations
                  )
                }
              : {})
          }
        : {
            ...page,
            ...(retainPageSessionLocations(current.sessionLocations, page)
              ? { sessionLocations: retainPageSessionLocations(current.sessionLocations, page) }
              : {})
          }
    }
    case 'earlier':
      return accepted === 'same' &&
        action.page.beforeSequence === current.messages[0]?.sequence &&
        group.id === current.group.id &&
        group.hostId === current.group.hostId
        ? {
            ...current,
            hasEarlier: action.page.hasEarlier,
            messages: upsert(current.messages, action.page.messages),
            replies: mergeReplies(current, action.page),
            ...(mergeSessionLocations(action.page.sessionLocations, current.sessionLocations)
              ? {
                  sessionLocations: mergeSessionLocations(
                    action.page.sessionLocations,
                    current.sessionLocations
                  )
                }
              : {})
          }
        : current
    case 'group':
      // A member change waits for the next read, which brings the rows that change rewrote.
      return accepted === 'same' ? { ...current, group } : current
  }
}

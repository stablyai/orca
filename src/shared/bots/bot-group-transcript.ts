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
  hasEarlier: boolean
  placementRefreshPending?: true
}

const PLACEMENT_REFRESH_ATTEMPTS = 3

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
  let result = await read({ beforeSequence, includeReplies: true })
  const oldest = current?.messages[0]
  const newestPageStart = result.messages[0]
  if (
    beforeSequence === undefined &&
    current &&
    oldest &&
    newestPageStart &&
    result.group.hostId === current.group.hostId &&
    result.group.id === current.group.id &&
    newestPageStart.threadId === oldest.threadId &&
    sameMembers(current.group, result.group) &&
    placementRevision(result.group) > placementRevision(current.group) &&
    oldest.sequence < newestPageStart.sequence &&
    newestPageStart.sequence <= (current.messages.at(-1)?.sequence ?? 0)
  ) {
    result = await refreshEarlierPlacements(read, result, oldest.sequence, isCurrent)
  }
  if (result.placementRefreshPending) {
    return result
  }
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

async function refreshEarlierPlacements(
  read: ReadRoom,
  initial: BotGroupTranscript,
  oldestSequence: number,
  isCurrent: () => boolean
): Promise<BotGroupTranscript> {
  let latest = initial
  for (let attempt = 0; attempt < PLACEMENT_REFRESH_ATTEMPTS && isCurrent(); attempt++) {
    const refreshed = await readPlacementPages(read, latest, oldestSequence, isCurrent)
    if (refreshed) {
      return refreshed
    }
    if (!isCurrent()) {
      break
    }
    latest = await read({ includeReplies: true })
    if (
      latest.group.id !== initial.group.id ||
      latest.group.hostId !== initial.group.hostId ||
      !sameMembers(initial.group, latest.group)
    ) {
      return latest
    }
  }
  return { ...latest, placementRefreshPending: true }
}

async function readPlacementPages(
  read: ReadRoom,
  latest: BotGroupTranscript,
  oldestSequence: number,
  isCurrent: () => boolean
): Promise<BotGroupTranscript | null> {
  let page = latest
  let first = page.messages[0]?.sequence
  const pages = [page.messages]
  while (first !== undefined && first > oldestSequence && page.hasEarlier && isCurrent()) {
    const earlier = await read({ beforeSequence: first, includeReplies: true })
    const start = earlier.messages[0]?.sequence
    if (
      start === undefined ||
      start >= first ||
      earlier.group.revision !== latest.group.revision ||
      placementRevision(earlier.group) !== placementRevision(latest.group) ||
      !sameMembers(latest.group, earlier.group)
    ) {
      return null
    }
    pages.push(earlier.messages.filter(({ sequence }) => sequence >= oldestSequence))
    page = earlier
    first = start
  }
  if (!isCurrent() || first === undefined || first > oldestSequence) {
    return null
  }
  return {
    ...latest,
    messages: pages.toReversed().flat(),
    hasEarlier: page.hasEarlier || first < oldestSequence
  }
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
  return withoutPromotedSourceTurns(
    [...byId.values()].sort((left, right) => left.sequence - right.sequence)
  )
}

function withoutPromotedSourceTurns(messages: BotGroupMessage[]): BotGroupMessage[] {
  const reports = new Map(
    messages.map((message) => [message.reportOperationId, message.reportSourceMessageId])
  )
  reports.delete(undefined)
  if (!reports.size) {
    return messages
  }
  return messages.map((message) => {
    const turns = message.turns.filter((turn) => reports.get(turn.operationId) !== message.id)
    return turns.length === message.turns.length ? message : { ...message, turns }
  })
}

function placementRevision(group: BotGroup): number {
  return group.placementRevision ?? 0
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
  if (action.kind === 'recent' && action.page.placementRefreshPending) {
    return current
  }
  if (!current) {
    return action.kind === 'recent' ? action.page : current
  }
  if (action.kind === 'sent') {
    return { ...current, messages: upsert(current.messages, [action.message]) }
  }
  const group = action.kind === 'group' ? action.group : action.page.group
  const sameGroup = group.id === current.group.id && group.hostId === current.group.hostId
  const accepted = acceptance(current, group)
  if (accepted === 'stale') {
    return current
  }
  switch (action.kind) {
    case 'recent': {
      const { page } = action
      if (
        sameGroup &&
        group.placementRevision !== undefined &&
        placementRevision(group) < placementRevision(current.group)
      ) {
        return current
      }
      // Older pages stay only while they still join the new page and no member left, since leaving rewrites their turns.
      const joins =
        page.messages.length === 0 ||
        current.messages.some((message) => message.id === page.messages[0].id)
      const placementsChanged =
        sameGroup && placementRevision(group) !== placementRevision(current.group)
      return accepted === 'same' && sameGroup && joins
        ? {
            ...current,
            group,
            messages: placementsChanged ? page.messages : upsert(current.messages, page.messages),
            hasEarlier: placementsChanged ? page.hasEarlier : current.hasEarlier,
            replies: mergeReplies(current, page),
            replyCursor: page.replyCursor
          }
        : page
    }
    case 'earlier':
      return accepted === 'same' &&
        placementRevision(group) >= placementRevision(current.group) &&
        action.page.beforeSequence === current.messages[0]?.sequence &&
        sameGroup
        ? {
            ...current,
            hasEarlier: action.page.hasEarlier,
            messages: upsert(current.messages, action.page.messages),
            replies: mergeReplies(current, action.page)
          }
        : current
    case 'group':
      // A member change waits for the next read, which brings the rows that change rewrote.
      return accepted === 'same'
        ? {
            ...current,
            group: {
              ...group,
              placementRevision: sameGroup
                ? current.group.placementRevision
                : group.placementRevision
            }
          }
        : current
  }
}

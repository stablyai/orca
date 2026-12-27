import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../agent-session/requests/structured-agent-session-turn-reply'
import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import { remoteAnswerLines, remoteMemberAsked } from './bot-group-remote-context'
import type { BotGroup, BotGroupMember, BotGroupMessage } from './bot-group-schema'

export {
  botGroupOperationAdmitted,
  botGroupSendOperation,
  botGroupTurnItems,
  createBotGroupJournalIndexer,
  type BotGroupLiveReader,
  indexBotGroupJournal,
  type BotGroupJournalLookup
} from './bot-group-journal'
export {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupTurnOperation
} from './bot-group-turn-operations'

export {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupUpdate,
  BotGroupReorder,
  BotGroupSend,
  BotGroupStop,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupDelete
} from './bot-group-command-schemas'

export {
  readBotGroupDisplayTurn,
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnEndFields,
  botGroupTurnHasSavedEnd,
  type BotGroupSavedTurnNoReplyKind,
  type BotGroupSavedTurnStatus
} from './bot-group-turn-end'

export {
  BotGroupReplyMode,
  botGroupOwnerMessageBlocks,
  botGroupTurnReplyText,
  withBotGroupTurnAnswer
} from './bot-group-schema'
export type {
  BotGroup,
  BotGroupLatest,
  BotGroupMember,
  BotGroupMessage,
  BotGroupMessageImage,
  BotGroupRemoteAsk,
  BotGroupRemoteMember,
  BotGroupThread,
  BotGroupTurn
} from './bot-group-schema'

/** The group and thread behind a room tab, whose entity is the group's id or a thread's. */
export function findBotGroupRoom(
  groups: readonly BotGroup[],
  roomId: string
): { group: BotGroup; threadId: string | undefined } | null {
  for (const group of groups) {
    if (group.id === roomId) {
      return { group, threadId: undefined }
    }
    if (group.threads?.some((thread) => thread.id === roomId)) {
      return { group, threadId: roomId }
    }
  }
  return null
}

/** The group as one room sees it: that room's member sessions in `members`. */
export function botGroupRoom(group: BotGroup, threadId: string | undefined): BotGroup {
  if (!threadId) {
    return group
  }
  const thread = group.threads?.find((thread) => thread.id === threadId)
  if (!thread) {
    throw new Error('This thread is no longer in the group.')
  }
  return { ...group, members: thread.members }
}

/** The room a current or former member session belongs to: the original room's (no threadId) or
 *  a thread's. For history only; access follows current members. */
export function findBotGroupRoomOfSession(
  groups: readonly BotGroup[],
  sessionId: string
): { group: BotGroup; threadId: string | undefined } | null {
  const holds = (room: Pick<BotGroup, 'members' | 'formerSessionIds'>) =>
    room.members.some((member) => member.sessionId === sessionId) ||
    room.formerSessionIds?.includes(sessionId) === true
  for (const group of groups) {
    if (holds(group)) {
      return { group, threadId: undefined }
    }
    const thread = group.threads?.find(holds)
    if (thread) {
      return { group, threadId: thread.id }
    }
  }
  return null
}

/** Every session that is or was a member of these rooms: the chats a group's items come from. */
export function botGroupSessionIds(
  rooms: readonly Pick<BotGroup, 'members' | 'formerSessionIds'>[]
): string[] {
  return rooms.flatMap((room) => [
    ...room.members.map((member) => member.sessionId),
    ...(room.formerSessionIds ?? [])
  ])
}

/** Every room's members: the original room's, then each thread's. */
export function botGroupRoomMembers(
  group: Pick<BotGroup, 'members' | 'threads'>
): BotGroupMember[][] {
  return [group.members, ...(group.threads ?? []).map((thread) => thread.members)]
}

/** A group member's own native session, as opposed to Home or any other chat. */
export function isBotGroupMemberSession(sessionId: string | null | undefined): sessionId is string {
  return sessionId?.startsWith('bot-group-member-') === true
}

/** A group thread room's id, as opposed to the group's original room id. */
export function isBotGroupThreadId(roomId: string | null | undefined): roomId is string {
  return roomId?.startsWith('bot-group-thread-') === true
}

const WOKEN_OPERATION_PREFIX = 'woken:'

/** The room's operation id for a turn a member opened on its own, which no send in its chat has. */
export const botGroupWokenOperation = (sessionId: string, turnItemId: string): string =>
  `${WOKEN_OPERATION_PREFIX}${sessionId}:${turnItemId}`

/** What a turn leaves on its post once its answer is a line of its own; clients read both as one. */
export const MOVED_GROUP_TURN = ':moved'

export const isBotGroupWokenOperation = (operationId: string): boolean =>
  operationId.startsWith(WOKEN_OPERATION_PREFIX)

/** The group room seat an automation's bot target runs in, if it runs in one. */
export function botGroupRoomSeatOfTarget(
  target: { runsIn: string; chat?: { sessionId: string } } | undefined
): string | undefined {
  const seat = target?.runsIn === 'chat' ? target.chat?.sessionId : undefined
  return isBotGroupMemberSession(seat) ? seat : undefined
}

/** A remote member's id in mentions and reply audiences: bot ids are unique only per computer. */
export const botGroupRemoteKey = remoteMemberKey

export function botGroupCompletedText(items: readonly AgentJournalRenderItem[]): string | null {
  return botGroupCompletedReply(items)?.text ?? null
}

/** A turn's finished reply (`text` cut for room history, `full` whole) and when it finished; null
 *  until it completes with text. */
export function botGroupCompletedReply(
  items: readonly AgentJournalRenderItem[]
): { text: string; full: string; completedAt: number | undefined } | null {
  const turn = items.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn' || turn.body.state !== 'completed') {
    return null
  }
  if (turn.body.outcome !== undefined && readAgentJournalTurnOutcome(turn.body) !== 'success') {
    return null
  }
  const completedAt = turn.body.completedAt
  const { botProse: full } = structuredAgentSessionTurnReply(items, turn.itemId)
  return full ? { text: sliceTailAtCodeUnitLimit(full, 16_000), full, completedAt } : null
}

/** What a member has not seen: posts and replies since it was last asked (all, if new), newest kept
 *  under the cap. Local replies are keyed by operation; remote answers ride on their post. A command's
 *  turn read none of the room, so it counts for nothing here. */
export function botGroupContext(
  posts: readonly BotGroupMessage[],
  completed: ReadonlyMap<string, string>,
  member:
    | Pick<BotGroupMember, 'botId' | 'sessionId'>
    | { remoteKey: string; maskLocalReferences: (text: string) => string },
  {
    neverReached,
    briefHistory,
    naming
  }: {
    neverReached?: ReadonlySet<string>
    briefHistory?: boolean
    naming?: {
      operationId: string
      author: BotGroupMessage['author']
      excerpt: (limit: number, unread: boolean) => string
    }
  } = {}
): string {
  const local = 'sessionId' in member ? member : null
  const remoteKey = 'remoteKey' in member ? member.remoteKey : null
  const messages = posts.filter((message) => !message.command)
  // A mark of a turn that never ran marks nothing its member had read.
  const unread = new Set(neverReached)
  messages.forEach(({ turns }) =>
    turns.forEach((turn) => turn.error && unread.add(turn.operationId))
  )
  const seen = messages.findLastIndex((message) =>
    local
      ? message.turns.some(
          (turn) =>
            turn.sessionId === local.sessionId &&
            !turn.mailbox &&
            !unread.has(turn.operationId) &&
            !(
              turn.operationId.endsWith(MOVED_GROUP_TURN) &&
              unread.has(turn.operationId.slice(0, -MOVED_GROUP_TURN.length))
            )
        )
      : remoteMemberAsked(message, remoteKey)
  )
  const mention = briefHistory && naming ? { author: naming.author, text: '' } : undefined
  const lines = messages.slice(Math.max(seen, 0)).flatMap((message, index) => [
    ...((seen !== -1 && index === 0) || !(message.text || message.images?.length)
      ? []
      : [
          {
            author: message.author,
            text: message.text,
            ...(message.images?.length
              ? { images: message.images.map(({ name, path }) => ({ name, path })) }
              : {})
          }
        ]),
    ...message.turns.flatMap((turn) => {
      const text = completed.get(turn.operationId)
      if (!text || turn.botId === local?.botId) {
        return []
      }
      return mention && naming?.operationId === turn.operationId
        ? [mention]
        : [{ author: { kind: 'bot' as const, id: turn.botId, name: turn.botName }, text }]
    }),
    ...remoteAnswerLines(message, remoteKey)
  ])
  const latest = lines.at(-1)
  // Keep the mention in its original place. An already read or off-page request is repeated
  // on its own, without any peer answer from that turn.
  const unreadMention = !!mention && lines.includes(mention)
  if (mention && naming) {
    const limit = botGroupContextLimit(true)
    let reserve = 0
    if (latest && latest !== mention) {
      const half = Math.floor(limit / 2)
      reserve =
        latest.text.length >= half ? half : Math.min(half, JSON.stringify(latest).length + 1)
    }
    mention.text = naming.excerpt(limit - reserve, unreadMention)
  }
  if (briefHistory && latest && latest !== mention) {
    const excerpt = briefHistoryExcerpt(
      latest,
      'remoteKey' in member ? member.maskLocalReferences : undefined,
      mention ? JSON.stringify(mention).length + 1 : 0
    )
    if (excerpt) {
      lines[lines.length - 1] = excerpt
    }
  }
  if (mention && !unreadMention) {
    lines.push(mention)
  }
  return fitBotGroupContext(lines, 0, briefHistory, mention)
}

/** Keep the end of a report that would otherwise displace the whole unread history. */
function briefHistoryExcerpt(
  latest: { author: BotGroupMessage['author']; text: string; images?: readonly unknown[] },
  mask?: (text: string) => string,
  reserved = 0
) {
  const limit = botGroupContextLimit(true) - reserved
  const fits = (line: { text: string }) =>
    line.text.length <= limit && JSON.stringify([line]).length <= limit
  if (fits(latest)) {
    return
  }
  // Cutting through a local path first could leave a suffix the remote mask no longer recognizes.
  const text = mask ? mask(latest.text) : latest.text
  const line = { author: latest.author, text, omittedImages: latest.images?.length }
  if (fits(line)) {
    return line
  }
  // Leave room for shorter preceding messages. Escaped text can cost more than one unit per character.
  for (let size = Math.floor(limit / 2); size > 0; size = Math.floor(size / 2)) {
    const excerpt = { ...line, text: sliceTailAtCodeUnitLimit(text, size), truncated: 'start' }
    if (fits(excerpt)) {
      return excerpt
    }
  }
  // If even the author won't fit, leave the omission to the normal fitter.
  return undefined
}

const BRIEF_HISTORY_LINES = 8
const OMITTED_HISTORY = JSON.stringify({ omitted: 'Earlier room messages' })

/** Leave room for the omission notice and its comma even when a hand-off fills the budget. */
export function botGroupContextLimit(briefHistory?: boolean): number {
  return briefHistory ? 4_000 - OMITTED_HISTORY.length - 1 : 24_000
}

/** Room history lines serialized under the context budget: the oldest go first, never the last
 *  `kept` (lines a turn must see, such as the reply that handed it the turn). */
export function fitBotGroupContext(
  lines: readonly unknown[],
  kept = 0,
  briefHistory = false,
  mention?: object
): string {
  const limit = botGroupContextLimit(briefHistory)
  // A brief catch-up only needs the last few lines. Skip encoding the full backlog.
  let start = 0
  while (!briefHistory && start < 2) {
    const context = JSON.stringify(lines.slice(start))
    if (context.length <= limit || start >= lines.length - kept) {
      return context
    }
    start++
  }
  const tail: string[] = []
  // Count the opening bracket, then each line and its comma or closing bracket.
  // Charge the required line once, even if an intervening post or the line count cuts us off.
  let pending = mention && JSON.stringify(mention)
  let length = 1 + (pending ? pending.length + 1 : 0)
  for (let index = lines.length - 1; index >= start; index--) {
    if (pending && lines[index] === mention) {
      tail.push(pending)
      pending = undefined
      continue
    }
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    length += encoded.length + 1
    if (
      (length > limit ||
        (briefHistory && tail.length + (pending ? 1 : 0) >= BRIEF_HISTORY_LINES)) &&
      index < lines.length - kept
    ) {
      if (pending) {
        tail.push(pending)
      }
      if (briefHistory) {
        tail.push(OMITTED_HISTORY)
      }
      break
    }
    tail.push(encoded)
  }
  return `[${tail.toReversed().join(',')}]`
}

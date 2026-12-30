import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../agent-session/requests/structured-agent-session-turn-reply'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import { remoteAnswerLines, remoteMemberAsked } from './bot-group-remote-context'
import type { BotGroup, BotGroupMember, BotGroupMessage } from './bot-group-schema'
import { isBotGroupMemberSession } from './bot-group-member-session'

export { isBotGroupMemberSession } from './bot-group-member-session'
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
  withBotGroupTurnAnswer,
  withBotGroupTurnEdit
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

/** The group as one room sees it: that room's member sessions in `members`, and who answers there. */
export function botGroupRoom(group: BotGroup, threadId: string | undefined): BotGroup {
  if (!threadId) {
    return group
  }
  const thread = group.threads?.find((thread) => thread.id === threadId)
  if (!thread) {
    throw new Error('This thread is no longer in the group.')
  }
  const { members, replyMode: own } = thread
  // A bot that left the group no longer answers its thread.
  const held = own?.kind !== 'bot' || members.some((member) => member.botId === own.botId)
  return { ...group, members, replyMode: (held && own) || group.replyMode }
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
  member: Pick<BotGroupMember, 'botId' | 'sessionId'> | { remoteKey: string },
  neverReached?: ReadonlySet<string>,
  /** When each edited post or reply was edited; one edited since the member last read is sent again. */
  editedAt?: ReadonlyMap<string, number>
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
      return text && turn.botId !== local?.botId
        ? [{ author: { kind: 'bot' as const, id: turn.botId, name: turn.botName }, text }]
        : []
    }),
    ...remoteAnswerLines(message, remoteKey)
  ])
  const readAt = messages[seen]?.createdAt ?? Infinity
  const editedSince = (postId: string) => (editedAt?.get(postId) ?? 0) >= readAt
  const corrected = messages.slice(0, seen + 1).flatMap((message, index) => [
    ...(editedSince(message.id) &&
    !(local && message.author.kind === 'bot' && message.author.id === local.botId)
      ? [{ author: message.author, text: message.text, edited: true }]
      : []),
    // The replies to the post it last read are among `lines`.
    ...(index === seen ? [] : message.turns).flatMap((turn) => {
      const text = editedSince(turn.operationId) && completed.get(turn.operationId)
      return text && turn.botId !== local?.botId
        ? [
            {
              author: { kind: 'bot' as const, id: turn.botId, name: turn.botName },
              text,
              edited: true
            }
          ]
        : []
    })
  ])
  return fitBotGroupContext([...corrected, ...lines])
}

/** The serialized room history a member turn quotes, at most. */
export const BOT_GROUP_CONTEXT_MAX = 24_000

/** A line cut shorter than this says too little to keep. */
const SHORTENED_LINE_MIN = 200

/** Room history lines serialized under the context budget, newest first: the first line past it loses
 *  its middle and the ones before go. Never the last `kept` (lines a turn must see, such as the reply
 *  that handed it the turn). */
export function fitBotGroupContext(lines: readonly unknown[], kept = 0): string {
  const whole = JSON.stringify(lines)
  if (whole.length <= BOT_GROUP_CONTEXT_MAX) {
    return whole
  }
  const tail: string[] = []
  // Count the opening bracket, then each line and its comma or closing bracket.
  let room = BOT_GROUP_CONTEXT_MAX - 1
  let index = lines.length - 1
  for (; index >= 0; index--) {
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    if (encoded.length >= room && index < lines.length - kept) {
      break
    }
    tail.push(encoded)
    room -= encoded.length + 1
  }
  const shortened = index >= 0 ? shortenedLine(lines[index], room - 1) : null
  if (shortened) {
    tail.push(shortened)
  }
  return `[${tail.toReversed().join(',')}]`
}

/** `line` serialized within `room`, its text's start and end around an ellipsis; null when little fits. */
function shortenedLine(line: unknown, room: number): string | null {
  if (typeof line !== 'object' || !line || !('text' in line) || typeof line.text !== 'string') {
    return null
  }
  const { text } = line
  const cut = (length: number): string =>
    JSON.stringify({
      ...line,
      text: `${sliceAtCodeUnitLimit(text, Math.floor(length / 2))}…${sliceTailAtCodeUnitLimit(text, Math.floor(length / 2))}`
    })
  // Color codes and quotes take several characters each when encoded, so look for the longest cut that fits.
  let fits = 0
  let tooLong = Math.min(text.length, room) + 1
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2)
    if (cut(length).length <= room) {
      fits = length
    } else {
      tooLong = length
    }
  }
  return fits < SHORTENED_LINE_MIN ? null : cut(fits)
}
